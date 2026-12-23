# Room to Meet 0.6.0 camera measurements

Edge 159.0.4402.78 on the Windows Ryzen 5 5500U laptop with integrated Radeon graphics. The baseline was [0.5.0](https://github.com/pseudosavant/ps-web-tools/tree/783b61c/meet). All tests used generated images, recorded inputs or previously measured detector traces. No live webcam, public room or second device was used.

## A low-resolution stream on a fast network

A two-window test with XL and 1080p enabled reproduced the normal 1080p to 720p transition under load. It did not reproduce the intermittent drop to a few hundred pixels. A two-person desktop camera normally has a 1080p ceiling. Even the first congestion reduction for a large tile allows 810p. A thumbnail can request 180p. The browser can also resize a stream independently. The segmentation grid is a separate internal resolution.

To isolate stale scaling, the test changed the active sender's scale factor from 1 to 4 behind the app's back. The viewer showed 270p. In two runs the actual video returned to 1080p in 5.05 and 6.85 seconds. The pinned rate ceiling stayed at 4.5 Mbps. This is a controlled reproduction of one possible cause. It cannot identify the original cause on two laptops.

The sender now reapplies the intended limits after negotiation and when changing the camera track. Recovery during playback requires a detailed HD request, HD input, a moving encoder below 65% of the expected short edge, a stable visible desktop call, no browser-reported limitation, under 1% loss and 10% bitrate headroom. It reasserts the limits after 4.5 seconds of consecutive evidence. After 10.5 seconds it can refresh the viewer's outgoing clone once. Missing evidence prevents recovery. The sender's Connections panel now distinguishes source size, requested ceiling, thumbnail requests and reported CPU or bandwidth limits.

## Preserving the viewer's fullscreen video

The old effect switch withdrew the camera from the call while rebuilding the graph. The viewer correctly treated a missing stream as the end of fullscreen. Room to Meet now stops the old outgoing clones immediately and retains the sender while the next safe frame is prepared. This avoids exposing the unprocessed camera during startup. Explicit camera off, failure and leave still revoke publication.

In the [two-window test](measurements/changes24.csv), all ten changes kept the video element, stream, live track and fullscreen state. The final run took 180 to 1,363 ms from each action to readiness plus four more frame callbacks. This includes test overhead. A brief pause remains possible. The test covered grain, both color controls, blur, blur strength, replacement and returning to plain video.

## Camera adjustments

[Worker measurements](measurements/camera24.csv) · [Filter comparisons](measurements/filters24.csv)

The standalone path skips model downloads, inference, mask history and blur passes. With background effects, the adjustments reuse the final shader. Both color controls share a 64 × 36 camera sample twice per second. After the first sample WebGPU copies 9 KiB asynchronously with at most one read pending. WebGL uses a small worker canvas. The replacement image never enters the meter. The estimate eases toward each new result over roughly a second.

- On a neutral ramp from 35 to 158, both renderers produced 11 to 244. The meter ignores the outer 1% at either end, leaves space for noise and caps gain at 1.95. It avoids amplifying almost flat images.
- On the warm test ramp, the brightest sample moved from RGB 174, 158, 142 to 163, 160, 156. White balance favors bright, nearly neutral pixels and limits channel changes to about 11%. Colored walls and mixed lighting can still fool it.
- With all three adjustments and no background, median worker batch time per frame was 2.18 ms at 720p and 3.49 ms at 1080p on WebGL. On WebGPU it was 3.80 and 3.12 ms. These short synthetic runs include scheduling and synchronization. They do not predict call latency or a ranking between APIs.

The 32 worker cases used ten timed six-frame batches after two warmups. The blur and replacement cases used a fixed 448 × 256 grid. A separate 1080p chart compared five candidate noise filters, the previous filter and unfiltered output on WebGL and WebGPU. Quality used 24 frames per chart. Timing used 96 frames. The chosen variant changes the luma and chroma weights without adding texture reads.

| Input noise | Unfiltered jitter | 0.5.0 | 0.6.0 | Texture contrast before and after |
| --- | ---: | ---: | ---: | ---: |
| Moderate | 7.00 | 4.56 | 4.28 | 0.92 to 0.91 |
| Strong | 10.99 | 6.73 | 6.38 | 0.86 to 0.83 |

Jitter is the RMS change between frames in flat regions, in 8-bit code values. Lower is better. Strong-noise hard-edge error fell from 4.84 to 4.61. A more aggressive candidate reached 6.25 jitter but retained only 0.80 contrast. The chosen version left the clean chart unchanged. These are generated charts. Real low-light cameras and skin tones still need visual testing.

## GPU memory and timing

[Paired trials and quality checks](measurements/history24.csv)

The two WebGPU history textures hold bounded opacity and guide colors. Storing four normalized bytes per pixel halves their footprint. The model weights and raw model output stay unchanged. The table uses 24 alternating pairs of seven-frame batches at 1080p with Low blur. Times are medians. The savings column is the median of the individual paired percentages. The last column comes from a separate four-clip comparison with six frames per clip.

| Mask grid | Prior ms | Compact ms | Paired saving | Wins | Mean absolute RGB change out of 255 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 640 × 384 | 9.44 | 9.10 | 2.08% | 14/24 | 0.00411 |
| 1024 × 640 | 18.74 | 17.94 | 4.73% | 17/24 | 0.00254 |
| 1280 × 768 | 30.39 | 30.73 | -3.21% | 11/24 | 0.00230 |

The release uses the compact history on the first two packed grids. That frees 1.875 and 5 MiB respectively, excluding driver padding. Across 149 million channel samples per grid, 1,519 and 338 differed by more than two codes. The largest changes were 5 and 11 codes. Raw model output matched. The largest grid stayed at half precision because the timing reversed between trials. Narrowing the horizontal blur buffer introduced more visible errors. Changing the center tap alone had no consistent benefit. Neither change shipped. Timing varied substantially under load. We did not measure physical memory bus traffic or battery consumption.

## Framing

[Trace replay](measurements/follow24.csv)

A square crop of a widescreen frame can move 21.875% of the source width in either direction. The old 9% limit left part of a face outside the crop near either edge. The viewer now uses all the available room after a sustained move. A clipped cheek can trigger a small correction even when the eyes are within the usual dead band.

Against 14 recorded solo traces, average eye offset changed from 6.00% to 5.90% of tile width. The 95th percentile was effectively unchanged at 21.1%. Motion time rose from 1.23 to 1.48 seconds per ten seconds. Neither policy reversed or moved in any of 196 group tests. The traces alone did not include the original extreme clipping case. Separate geometric tests covered both edges, a full crossing and a clipped cheek. Desktop and narrow browser checks also exercised a recorded off-center face.

## End-to-end playback

[All 16 playback runs](measurements/playback24.csv)

Two local Edge endpoints shared one GPU. A recorded 1080p30 source fed Low blur and a hardware H.264 encoder. The benchmark deliberately staged the alternate hardware profile to compare similar encoder states. The release waits for evidence before trying a different profile. Each run measured four three-second playback windows after startup. The sender counter covers a longer interval that includes the encoder transition. The display rate is the average of the four windows. Delay is the mean of the windows' estimated median capture-to-display times.

| Release run | Processing | Sent fps | Displayed fps | Delay in ms |
| --- | --- | ---: | ---: | ---: |
| 11 | 720p automatic | 28.13 | 26.90 | 104 |
| 12 | 720p automatic with all adjustments | 28.06 | 26.82 | 188 |
| 13 | 1080p fixed 1024 XL with all adjustments | 29.09 | 29.82 | 154 |
| 14 | 1080p fixed 1280 XL with all adjustments | 23.42 | 21.14 | 231 |
| 15 | 720p automatic with all adjustments | 30.01 | 29.57 | 73 |
| 16 | 720p automatic | 30.02 | 29.90 | 78 |

The two adjusted 720p runs averaged 0.21 fewer displayed frames per second than the two controls. Browser CPU time across both endpoints averaged about 0.03 additional cores. The delay difference changed substantially between pairs. The earlier capture-size experiment also varied widely. One unadjusted control fell to 15.91 displayed fps. Requesting 720p capture directly did not produce a repeatable win. Runs 1 through 10 used the original history format. Runs 3 through 6 used the synchronous meter prototype. Runs 9 and 10 tested the asynchronous meter before compact history.

The compact XL run came close to 1080p30. The larger grid dropped 44 frames during the measured windows. These fixed-grid runs stress the renderer by bypassing normal size adaptation. They are short samples on one machine. Keep automatic detail as the default.

## Repeating the checks

Run from `meet/` with Playwright and the browser paths from the [test setup](../../README.md). Use separate shells or clear the named environment variables between studies. The private video fixtures and detector traces are not in the repository.

- Run `npm test`, `npm run test:background`, `npm run test:shaders` and `npm run test:framing`. The framing test accepts `FRAMING_CLIP`.
- Use a local 1080p30 I420 Y4M recording for `TEST_CAMERA`. Set `RECOVERY23=1`, `FILTERS24=1` and `SCALE24=1` for `npm run test:call`. This test deliberately changes a sender scale on the local connection.
- Run `node benchmarks/hd/camera24.mjs` for the ramp checks. For `node benchmarks/hd/noise21.mjs`, set `HEIGHT21=1080` and `PROFILES21=stock,prior24,soft24,light24,range24,slope24,joint24`. Use `GRAIN23=3.5` and then `5.5`. The prior shader and the kernel control need the 0.5.0 commit in local Git history.
- Set `STUDY24=1`, `YUV21=1`, `ROUNDS=24`, `BATCH=7` and `NFRAMES=12`. Run `node benchmarks/hd/gpu21.mjs compare 1024 mask8`. Repeat for 640 and 1280. For quality, unset `YUV21`, set `HD` to the existing lab root, `SCENES21=111,114,127,139` and `NFRAMES=6`. Replace `compare` with `quality`. Use `node benchmarks/hd/framing21-score.mjs --json` with the same lab root and the saved round 20 traces.
- Set `WINDOWS19=1`, `WINDOW19_MS=3000`, `BLUR19=low`, `DECODER22=1`, `HEIGHT19=1080` and `RECEIVER19=xl1024` or `xl`. Run `node benchmarks/hd/call21.mjs release+hardware+seed2200+noise+color24`. For 720p use `HEIGHT19=720`, `RECEIVER19=adaptive` and `release+hardware+seed1467+auto` with and without `+noise+color24`.
