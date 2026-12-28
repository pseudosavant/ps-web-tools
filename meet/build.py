# /// script
# requires-python = ">=3.11"
# dependencies = ["esbuild-bin==0.28.2"]
# ///
"""Build the redistributable file with uv run meet/build.py."""
import argparse
import base64
import gzip
import hashlib
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
import tempfile

from esbuild_bin import find_esbuild_bin

ROOT = Path(__file__).resolve().parent
MAX_BYTES = 20_000_000
WORKERS = ("longpipe-support.js", "longpipe-worker.js", "framing-worker.js", "recording-worker.js")
MODELS = (
    "vendor/framing/yunet.bin", "vendor/framing/yunet.wasm",
    "vendor/background-effects/longpipe/model_small.f16.bin",
    "vendor/background-effects/longpipe/model_hd.f16.bin",
    "vendor/background-effects/longpipe/model_xl.packed.bin",
)
NOTICES = (
    "vendor/LICENSE.txt", "vendor/qrcode-generator.LICENSE.txt", "vendor/framing/LICENSE",
    "vendor/background-effects/longpipe/LICENSE", "vendor/background-effects/longpipe/WEIGHTS_LICENSE",
)


def text(path):
    return (ROOT / path).read_text(encoding="utf-8")


def b64(data):
    return base64.b64encode(data).decode("ascii")


def csp_hash(code):
    return "'sha256-" + b64(hashlib.sha256(code.encode()).digest()) + "'"


class SingleFileCheck(HTMLParser):
    """Catch new external shell assets even if their UI is initially hidden."""

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key in {"src", "poster", "srcset"} or (tag == "link" and key == "href"):
                if key == "srcset" or not (value or "").startswith("data:"):
                    raise ValueError(f"Unpacked resource on {tag}: {key}")


def bundle(folder, entry):
    # No code splitting. Every worker must run from a fresh Blob URL.
    subprocess.run([find_esbuild_bin(), entry, "--bundle", "--minify", "--charset=utf8",
                    "--target=es2022", "--format=esm", "--platform=browser", "--log-level=warning",
                    "--outfile=out.mjs", "--metafile=meta.json"], cwd=folder, check=True)
    meta = json.loads((folder / "meta.json").read_bytes())
    if list(meta["outputs"]) != ["out.mjs"] or meta["outputs"]["out.mjs"]["imports"]:
        raise ValueError(f"Unexpected external dependency in {entry}")
    return (folder / "out.mjs").read_text(encoding="utf-8")


def build(folder):
    # Isolate the portable adapter. Never edit the working copy or include
    # tests, user files, generated builds or a local node_modules directory.
    for pattern in ("*.js", "vendor/*.js", "vendor/background-effects/longpipe/*.js"):
        for path in ROOT.glob(pattern):
            if path.name in ("sw.js", "resources.js"):
                continue
            relative = path.relative_to(ROOT)
            dest = folder / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(text(relative).encode())
    (folder / "resources.js").write_bytes(text("portable/resources.js").encode())
    main = bundle(folder, "app.js")
    blocks = {name: bundle(folder, name).encode() for name in WORKERS}
    for name in MODELS:
        blocks[name] = (ROOT / name).read_bytes()
    for scene in ("garden", "library", "office", "studio"):
        name = f"backgrounds/{scene}.webp"
        blocks[name] = (ROOT / name).read_bytes()
    for catalog in sorted((ROOT / "locales").glob("*.json")):
        data = json.loads(text(catalog))
        blocks["locales/" + catalog.name] = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()

    page = text("index.html")
    version = json.loads(text("package.json"))["version"]
    if f'name="room-to-meet-version" content="{version}"' not in page or f"const version = '{version}'" not in text("app.js"):
        raise ValueError("Mismatched app versions")
    styles = re.findall(r'<link rel="stylesheet" href="([^"]+)">', page)
    css = "\n".join(text(path) for path in styles)

    def image(name):
        path = ROOT / name
        mime = {".png": "image/png", ".webp": "image/webp"}[path.suffix]
        return "data:" + mime + ";base64," + b64(path.read_bytes())

    css = re.sub(r"""url\(['"]?([^'")]+)['"]?\)""", lambda m: "url(" + image(m[1]) + ")", css)
    if not css or re.search(r"@import\b", css, re.I):
        raise ValueError("Expected local stylesheets without imports")
    page = re.sub(r'  <link rel="(?:manifest|modulepreload|stylesheet)" [^>]+>\n', "", page)
    page = page.replace('"icon-192.png"', '"' + image("icon-192.png") + '"')
    manifest = json.loads(text("manifest.webmanifest"))
    for icon in manifest["icons"]:
        icon["src"] = image(icon["src"])
    # Use the actual deployment filename, never a query, hash or guessed
    # directory. Browsers decide whether to offer installation.
    main = text("portable/manifest.js").replace("__MANIFEST__", json.dumps(manifest, ensure_ascii=False)) + main
    if re.search(r"</script|<!--|<script\b", main, re.I) or "</style" in css.lower():
        raise ValueError("Unsafe inline HTML boundary")
    policy = re.search(r'Content-Security-Policy" content="([^"]+)"', page)[1]
    directives = dict(part.strip().split(" ", 1) for part in policy.split(";"))
    directives.update({
        "script-src": csp_hash(main) + " 'wasm-unsafe-eval'",
        "style-src": csp_hash(css),
        "worker-src": "blob:",
        "img-src": "data: blob:",
        "manifest-src": "blob:",
        "connect-src": directives["connect-src"] + " blob:",
    })
    page = page.replace(policy, "; ".join(f"{k} {v}" for k, v in directives.items()))
    marker = '<script type="module" src="app.js"></script>'
    if page.count(marker) != 1:
        raise ValueError("Unexpected application entry point")
    page = page.replace(marker, f'<style>{css}</style>\n  <script type="module">{main}</script>')
    check = SingleFileCheck()
    check.feed(page)
    check.close()
    # Inert blocks are outside the body localization walker and not parsed
    # as JavaScript. Only the selected resources are decoded at run time.
    tags = [f'<script id="meet-asset-{name}" type="application/octet-stream">{b64(data)}</script>'
            for name, data in blocks.items()]
    notices = "\n\n".join(f"{name}\n{text(name)}" for name in NOTICES)
    tags.append('<template id="third-party-notices"><pre>' + html.escape(notices) + '</pre></template>')
    payload = page.replace("</head>", "\n".join(tags) + "\n</head>").encode()
    if len(payload) >= MAX_BYTES:
        raise ValueError(f"{len(payload):,} bytes exceeds the portable size budget")
    # Count exact encoded bytes. Keep the wrappers, notices and icons in
    # the shell. Individual compressed sizes use independent dictionaries.
    parts = {"app.js + manifest": main.encode(), "styles": css.encode()}
    parts.update({name: tag.encode() for name, tag in zip(blocks, tags)})
    parts["HTML + notices"] = page.replace(main, "").replace(css, "").replace("</head>", "\n" * len(blocks) + tags[-1] + "\n</head>").encode()
    if sum(map(len, parts.values())) != len(payload):
        raise ValueError("Unaccounted embedded content")
    return payload, version, parts


def sizes(data):
    return {"raw": len(data), "gzip6": len(gzip.compress(data, compresslevel=6, mtime=0))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "meet.html")
    parser.add_argument("--check", action="store_true", help="Rebuild in memory and verify both existing output files")
    parser.add_argument("--report", type=Path, help="Save a JSON size breakdown including gzip level 6")
    parser.add_argument("--compare", type=Path, help="Compare against a previous JSON report")
    parser.add_argument("--max-gzip", type=int, help="Fail if the complete level 6 gzip exceeds this many bytes")
    args = parser.parse_args()
    path = args.output.resolve()
    if path.suffix.lower() != ".html" or path == ROOT / "index.html":
        parser.error("Choose a separate .html file")
    with tempfile.TemporaryDirectory() as tmp:
        payload, version, parts = build(Path(tmp))
    digest = hashlib.sha256(payload).hexdigest()
    checksum = f"{digest}  {path.name}\n".encode()
    side = path.with_name(path.name + ".sha256")
    total = sizes(payload)
    print(f"Gzip level 6 | {total['gzip6']:,} bytes")
    if args.report or args.compare:
        assets = {key: sizes(data) for key, data in parts.items()}
        if args.compare:
            previous = json.loads(args.compare.read_text(encoding="utf-8"))
            old = previous["assets"]
            for key in sorted(old.keys() | assets.keys()):
                delta = assets.get(key, {}).get("raw", 0) - old.get(key, {}).get("raw", 0)
                if delta:
                    print(f"{delta:+,} bytes | {key}")
            print(f"{total['gzip6'] - previous['total']['gzip6']:+,} bytes | Gzip total")
        if args.report:
            if args.report.suffix.lower() != ".json":
                parser.error("Choose a separate .json report file")
            if args.report.exists():
                prior = json.loads(args.report.read_text(encoding="utf-8"))
                if not isinstance(prior, dict) or not {"version", "sha256", "assets", "total"} <= prior.keys():
                    parser.error("The selected file contains something other than a size report.")
            report = {"version": version, "sha256": digest, "total": total, "assets": assets}
            args.report.write_bytes((json.dumps(report, indent=2) + "\n").encode())
    if args.max_gzip is not None and total["gzip6"] > args.max_gzip:
        parser.error("Portable gzip size budget exceeded")
    if args.check:
        if not path.is_file() or not side.is_file() or path.read_bytes() != payload or side.read_bytes() != checksum:
            parser.error("Missing or stale portable build. Run without --check to rebuild.")
        print("Rebuild and checksum match.")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)
        side.write_bytes(checksum)
    print(f"Room to Meet {version} | {len(payload):,} bytes | {path}\nSHA-256 {digest}")


if __name__ == "__main__":
    main()
