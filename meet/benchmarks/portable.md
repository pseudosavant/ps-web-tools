# Portable Room to Meet

Download [meet.html](https://github.com/pseudosavant/ps-web-tools/releases/download/room-to-meet-v0.23.0/meet.html) from the [0.23.0 release](https://github.com/pseudosavant/ps-web-tools/releases/tag/room-to-meet-v0.23.0). The single file is 16,959,749 bytes. Its optional [SHA-256 checksum](https://github.com/pseudosavant/ps-web-tools/releases/download/room-to-meet-v0.23.0/meet.html.sha256) is for verification. Only the HTML file goes on your server.

## Host a copy

1. Put the file on a static HTTPS server. Serve it as UTF-8 HTML. Use a dedicated origin you trust. Other scripts and service workers on the same origin can affect stored organizer links, saved provider keys and recovery copies.
2. Open that address and create an invitation. A URL such as `https://calls.example.org/tools/video.html` works. The filename and path stay in the link. The query is removed. Meeting details and credentials use the fragment. Keep private start links to yourself.
3. Replace the file at the same address to upgrade. Use revalidation for the HTML so browsers pick up new releases. Keep a previous copy for rollback. Open calls keep using the version already loaded. Do not rewrite, minify or inject scripts into the file after building. That can break its content security policy.

Use localhost for development. A double-clicked local file has no address that other people can open. [Media capture requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

The file carries its own code, images, model weights and translations. Meetings still need WebRTC connectivity, public discovery relays and ICE. Optional AI requests go to the selected provider when you request processing. The app creates a manifest in memory. Browser installation support varies. The portable version registers no service worker and leaves other registrations alone. The normal Pages deployment continues to use separate assets, on-demand models and its update worker. [Worker registration requirements](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register)

## Build with uv

From the repository root with [uv](https://docs.astral.sh/uv/guides/scripts/) installed, run

```powershell
uv run --locked meet/build.py
```

This produces `meet/meet.html` and `meet/meet.html.sha256`. Both are ignored by Git. To pick a different destination, add `--output ./dist/video.html`. To verify the default outputs with a warm cache, run

```powershell
uv run --offline --locked meet/build.py --check
```

The build displays the exact file size and its gzip level 6 size. For a per-asset report, add `--report sizes.json`. Save reports outside the web root. Compare the next build with `--compare sizes.json`. Add `--max-gzip 13000000` for a compressed size check. The standard 20 MB limit applies to the uncompressed HTML. The report counts the actual encoded bytes of each resource. Its compressed total uses one continuous gzip stream. Separate compressed resource sizes are useful estimates and do not add up exactly.

The verifier rebuilds in a temporary folder and compares both files byte for byte. The initial run can download Python and the platform-specific [esbuild-bin](https://pypi.org/project/esbuild-bin/) wheel. The script pins the package. The adjacent lockfile records the wheel hashes. This package distributes the esbuild binary for Python. No Node installation, project environment or npm install is needed to package the app. The browser test harness still uses Node and Playwright.

## Packaging

- Use the normal source files with a [portable resource adapter](../portable/resources.js) in an isolated build folder. The regular deployment uses [resources.js](../resources.js). Bundle the app and each of four module workers separately. Reject unresolved imports.
- Inline the ordered stylesheets, thumbnails, icons and manifest. Embed eight translated catalogs plus English UI strings, four WebP scenes, YuNet, its Wasm runtime, and Longpipe Small, HD and XL. Include the third-party notices. Model data stays encoded until requested. A worker requests just the data it needs over a private message port.
- Use SHA-256 hashes of the inline code and CSS in the policy. Allow Blob workers and Wasm compilation. Keep provider destinations restricted. Verify the expected model bytes before use.
- Fail at 20,000,000 bytes, on a mismatched app version, on stray shell assets or on additional module dependencies. Keep the versioned binary in GitHub Releases. The [earlier size model](portable-size.mjs) is useful for compression experiments. The actual file is the release size measurement.

## Check a release

After building, run from `meet` with the usual Playwright setup.

```powershell
npm run test:portable
$env:MEET_FILE = 'meet.html'
npm run test:entry
$env:ENTRY_BROWSER = 'webkit'
npm run test:entry
```

The [portable test](check-portable.mjs) serves a renamed file under a nested HTTPS path on a different origin from the normal app. It blocks unexpected requests, checks the digest and embedded resources, exercises every language, verifies organizer backup and guest calendar links, and opens a three-person call with local simulated relays. It tests camera and chat interoperability, blur and replacement on supported devices, worker startup, a large ZIP job, audio export and reopening, and a simulated transcription and summary. It corrupts model bytes in a separate synthetic preview to check that the camera shuts down. Test desktops and phone layouts separately. A real phone is still needed to check keyboard behavior, memory pressure, media interruptions and installation.
