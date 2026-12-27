# Plan for a portable Room to Meet

Keep the normal Pages app at `/ps-web-tools/meet/`. Offer one self-contained `meet.html` download for people who want to host the same release. This is a design and size study. There is no portable build yet.

## Distribution

- Build from the same tagged source as the site. Publish a versioned GitHub Release asset named `meet.html` and a separate SHA-256 checksum. Link to the asset from the tool's own README. Keep generated megabytes out of the normal Pages update, app cache and Git history.
- Support an arbitrary filename or subdirectory on a dedicated static HTTPS origin. Use localhost for testing. Check secure context and permissions before opening devices. Treat double-clicking a file as unsupported for sharing. A local path isn't a remotely reachable invitation. [Media capture requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
- All app resources travel in the file. Calls still need discovery and ICE connectivity. Keep the existing relay list, invite protocol and admission defaults. Keep provider requests optional and explicit. Defer TURN, sidecars, custom relays and install metadata.
- No service worker registration or install prompt in the portable build. Registration requires an HTTP or HTTPS worker script. Never unregister another app's worker. A separate origin also isolates storage from other tools and avoids an existing worker controlling the page. [Registration restrictions](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register)

## Footprint

Run `node benchmarks/portable-size.mjs` in `meet/`. Values are approximate decimal MB for the 0.20.0 sources.

| Payload | Source bytes in MB | Encoded estimate in MB |
| --- | ---: | ---: |
| App, libraries, icons and notices | 1.31 | 0.55 |
| Eight additional languages | 0.54 | 0.20 |
| Background images and thumbnails | 0.32 | 0.43 |
| Framing weights, kernels and license | 0.21 | 0.26 |
| Longpipe, Small and HD | 2.90 | 3.18 |
| XL weights | 8.03 | 10.10 |
| **All** | **13.30** | **14.72** |

The estimate compares per-file gzip and raw bytes, keeps the smaller result and accounts for base64. HTTP gzip of that combined representation is about 11.1 MB. Plain text plus base64 binaries would be about 17.0 MB. These are payload estimates. Final markup, bundling, escaping, inline startup code, duplication across workers and server compression will move the result.

Excluding XL would bring the encoded payload to about 4.6 MB. Keep XL in the first download to preserve the best effect quality. The hosted version still wins for people who never use effects. They can skip those bytes entirely.

## Implementation sequence

1. **Fix URL handling first.** Add one entry URL helper for creation, history, paste, saved meetings, calendar validation, clear data and return home. The current directory resolution in `app.js`, `invitations.js`, `calendar.js` and `saved-meetings.js` would drop the filename. Keep the path and strip query and fragment in portable mode. Continue emitting directory URLs in Pages mode. Rebuild pasted invites on the current origin. Test organizer and guest round trips, calendar exports and QR codes. Keep private capabilities out of guest exports.
2. **Bundle a minimal working call.** Use a pinned build-only bundler under the tool. Inline a single module, the ordered CSS, icon sprite and notices. Generate a content security policy with build-time hashes for exact inline code and styles. Escape HTML end tags before hashing and normalize line endings. Avoid runtime evaluation, external scripts, remote fonts and inline event handlers. Keep the current network allowlist and no-referrer policy. [CSP hashes](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP)
3. **Provide a small asset reader.** Package named, inert data blocks with a release manifest of lengths and digests. Use explicit mappings for catalogs, thumbnails, full-size presets, models and framing. Decode just the requested asset. Use gzip only where smaller, restore the original bytes before integrity checks and bound intermediate allocations. Avoid decoding all models into one permanent buffer. Keep external fetches such as transcription out of this reader. [Streaming decompression](https://developer.mozilla.org/en-US/docs/Web/API/DecompressionStream)
4. **Bundle the four worker entry points separately.** Cover capability probes, Longpipe, framing and ZIP processing. Resolve static and dynamic imports at build time, including Longpipe chunks. A Blob worker cannot rely on the hosted relative paths. Transfer requested model buffers on demand. Release object URLs and terminate workers on error, stop and meeting exit. Permit Blob workers only in the portable policy. Verify WebAssembly compilation for framing against the inherited policy. Test a narrowly scoped Wasm permission if necessary. Keep general string evaluation disabled. [Worker origins and policy](https://developer.mozilla.org/en-US/docs/Web/API/Worker/Worker)
5. **Package and verify.** Include the Trystero, QR, Longpipe code and weight notices and the YuNet license. Verify a deterministic build twice. Exclude all keys, saved links, recordings, review captures, benchmark data and development files. Publish only after the checks below pass.

## Release checks

- Serve one file from a clean nested path and return 404 for every other local URL. Fail on any unexpected asset request or CSP violation. Check that no relay opens before Join. Verify provider calls with mocks only.
- Exercise a renamed file, a second origin, both portable and hosted clients in one meeting, and an ordinary hosted upgrade. Inspect copied URLs, QR payloads, history, downloaded private links and calendar content.
- Run the same screen matrix, real browser calls, camera switching, rotation, blur, replacement, framing, file transfers, local recording, ZIP reopening and mocked transcripts. Simulate a damaged model. A requested background effect must fail closed.
- Compare first usable UI, first decoded frame, peak memory, effect startup and teardown with the hosted release. Include a real iPhone and a midrange Android phone before recommending the download for mobile use.
- Document manual upgrades by replacing the file at the same path. Retain the previous release asset for rollback.
