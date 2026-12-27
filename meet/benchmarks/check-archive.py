"""Independently check a synthetic recording with Python, FFprobe and FFmpeg.

Use only with the local benchmark archives. Print no filenames or participant
labels. Timestamps in the manifest refer to recorded time, excluding pauses.
"""

import argparse
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_STORED, ZipFile


def inspect(path):
    source = ["-protocol_whitelist", "file", "-i", str(path)]
    metadata = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries",
        "stream=codec_name,codec_type,channels:format=duration", "-of", "json", *source
    ])
    info = json.loads(metadata)
    [stream] = info["streams"]
    assert stream["codec_type"] == "audio"
    # Count real decoded samples. Do not rely on container metadata alone.
    result = subprocess.run([
        "ffmpeg", "-nostdin", "-hide_banner", "-xerror", *source, "-vn",
        "-af", "aformat=sample_rates=16000:channel_layouts=mono,"
        "astats=measure_perchannel=none:measure_overall=Number_of_samples+RMS_level",
        "-f", "null", "-"
    ], check=True, stderr=subprocess.PIPE, encoding="utf8", errors="replace")
    samples = int(re.search(r"Number of samples:\s*(\d+)", result.stderr)[1])
    rms = float(re.search(r"RMS level dB:\s*([-\w.]+)", result.stderr)[1])
    assert samples > 0 and math.isfinite(rms), "Empty or entirely silent track"
    return stream, round(samples / 16), round(float(info["format"].get("duration", 0)) * 1000), round(rms, 1)


def check(filename, expected, bound):
    with ZipFile(filename) as archive, TemporaryDirectory() as directory:
        manifest = json.loads(archive.read("timing.json"))
        duration = manifest["durationMs"]
        files = manifest["files"]
        assert len(archive.infolist()) == len(set(archive.namelist())) == len(files) + 1
        assert len({row["name"] for row in files}) == len(files)
        assert files[0]["name"].startswith("mix.") and not files[0]["offsetMs"]
        if expected:
            assert len(files) == expected + 1
        print(json.dumps(dict(durationMs=duration, tracks=len(files),
                              gaps=len(manifest["gaps"]), size=Path(filename).stat().st_size)))
        ends = []
        for index, entry in enumerate(files):
            item = archive.getinfo(entry["name"])
            assert item.compress_type == ZIP_STORED and item.file_size > 0
            offset = entry["offsetMs"]
            assert 0 <= offset < duration
            local = Path(directory) / "track"
            # Reading through EOF checks each CRC without extracting a supplied path.
            with archive.open(item) as src, local.open("wb") as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)
            stream, decoded, header, volume = inspect(local)
            ends.append(offset + decoded)
            print(json.dumps(dict(track=index, offsetMs=offset, decodedMs=decoded,
                                  headerMs=header, errorMs=ends[-1] - duration,
                                  rmsDB=volume, **stream)))
        drift = max(abs(end - duration) for end in ends)
        print(json.dumps(dict(endSpreadMs=max(ends) - min(ends), maxErrorMs=drift)))
        if bound is not None:
            assert drift <= bound, "Decoded audio timing outside tolerance"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--participants", type=int)
    parser.add_argument("--max-error-ms", type=int)
    args = parser.parse_args()
    check(args.archive, args.participants, args.max_error_ms)
