# Room to Meet 0.23.0

## Sharing

Zoom and pan an incoming screen using the controls, a double-click or touch. Focus a zoom control to use the keyboard. Only your view moves. A new share starts at its original size. A pinned screen now fits two camera thumbnails side by side at phone widths. The [zoom check](check-share-zoom.mjs) exercises the live view, fit, orientation, touch, layout, sharing changes and cleanup at 320, 390 and 1280 pixels.

Source audio starts unchecked for each share. The extra audio explanation appears when you select it. The browser still controls what can be captured.

### Should sharing offer a motion mode?

We kept the detail hint. The motion hint sometimes took less encoder time but dropped a lot of spatial detail without consistently improving frame rate. It remains a benchmark option. The following results are medians over four trials in each mode with one pinned viewer, 8.2 seconds per trial after three seconds of warm-up. Order alternated. A 1280 × 720 canvas panned across a repeatable texture at 30 fps.

| Ceiling in kbps | Hint | Sent kbps | Encoded fps | Encode ms/s | Luma PSNR in dB |
| ---: | --- | ---: | ---: | ---: | ---: |
| 650 | Detail | 641 | 30.0 | 132 | 35.36 |
| 650 | Motion | 650 | 29.9 | 66 | 23.47 |
| 1500 | Detail | 1499 | 29.8 | 174 | 42.61 |
| 1500 | Motion | 1397 | 29.8 | 114 | 25.35 |
| 4500 | Detail | 2432 | 30.0 | 227 | 45.07 |
| 4500 | Motion | 3834 | 29.7 | 213 | 27.00 |

The [video benchmark](video.mjs) reads a frame number from the received picture to draw the corresponding original. It measures brightness error on the center 1024 × 576 pixels at the original display size, excluding the frame number. Higher PSNR means less measured error. It does not measure perception. An initial attempt using an off-page video did not yield enough decoded samples. The test now displays the receiver while sampling. These are local Chrome 159 results on Windows under shared load. Video content, browsers and hardware can differ. A second two-viewer trial without sampling saw 4939.5 versus 7437 kbps and 29.8 versus 29.9 fps respectively at the highest ceiling.

To repeat a row pair, set `SOURCE=screen`, `PROFILE=pinned`, `MOTION_COMPARE=1`, `FIDELITY=1`, `VIEWERS=1`, `RUNS=4`, `DURATION_MS=8200` and `BITRATE_KBPS` to the desired ceiling before running `npm run bench:video`.

## Chat and files

Search scans the latest 200 messages and authors held in this tab. A matching message stays in context. Copy and plain-text downloads require an explicit action. No automatic chat history is saved. [Chat checks](check-chat.mjs) include message eviction, long text, nine languages at 320 pixels, denied clipboard access, export and cleanup. The call test also checks delivery, copying Markdown and inert links.

The [file transfer report](file-transfers.md) covers throughput, cancellation, confirmation and retries. Local transfers keep sending up to four chunks per recipient while waiting for confirmations. Audio pressure still pauses new chunks. A retry requires the original authorized connection and fresh acceptance.

The [0.22.0 group runs](group-022.md) cover galleries of two to eight people. This release also reuses the audio receiver while its track stays active. The speaker test took 42 samples across two microphones without another receiver search after initial setup. Mute, track replacement, hiding the tab and disconnect discard that state.

## Distribution

The [portable build](portable.md) is 16,959,749 bytes and 11,760,627 bytes with gzip level 6. The offline rebuild matched. The portable and hosted guest test verified chat and video interoperability, recording, worker setup and model integrity. Cloud responses were simulated.
