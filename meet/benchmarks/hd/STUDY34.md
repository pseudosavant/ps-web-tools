# Camera recovery and packed shader experiment

**Keep the recovery change. Leave the new kernels in the benchmark.** The kernels won 818 of 1,200 fixed-grid trials and preserved the output pixels. In complete calls with Low blur and grain reduction at 1080p they lost 0.58 displayed fps on average. The second round of calls confirmed the direction of that result.

We used [0.15.0](https://github.com/pseudosavant/ps-web-tools/commit/76451222cb87f853eba3ae52c553d45b8b80eacf) as the control. All runs used one Windows laptop with Ryzen 5 5500U integrated graphics. No physical webcam, private meeting, remote service or second computer was involved.

## What ships

A camera that has fallen from the packed 512 × 288 mask to 448 × 256 must show both spare GPU time and at least 94% of the target frame cadence before trying a larger mask again. This prevents fast GPU probes from triggering upgrades while delivered frames are still late. When an upgrade to 512 or 640 fails again within twelve measured delivery windows, the next retry waits for 90 probes instead of 60. At 30 fps this adds about four seconds. The first cooldown is unchanged.

Initial grid selection, mobile behavior, XL, WebGL, image processing and frame rate limits are unchanged.

## Recovery under pressure

In a preliminary 720p call with other local work competing for resources, the camera switched between 448 and 512 eight times in roughly 80 seconds. Each switch builds a worker and runs a warmup frame. We could reproduce the underlying decision with late delivery and intermittent fast GPU probes.

The [controller test](controller34.mjs) isolates those decisions. It runs 25 fixed seeds per scenario and version. Each run starts with ten healthy seconds. Pressure lasts 62.2 to 115 seconds. Another minute checks recovery. We assumed 850 ms for a worker switch, a 30 fps source, a probe every four frames and small timing variations. The [results](measurements/controller34.csv) count requests for a different graph through the end of the pressure period, including the initial upgrade. These are simulated controller responses.

| Scenario | Requests before → after | Mean mask width before → after | Recovery in seconds before → after |
| --- | ---: | ---: | ---: |
| Steady delivery, late GPU probes | 1 → 1 | 640 → 640 | 0.02 → 0.02 |
| Only 640 overloads | 15.12 → 12.24 | 551.8 → 543.8 | 4.84 → 6.97 |
| Even 448 delivers late | 15.68 → 3 | 465.0 → 456.5 | 7.48 → 6.97 |
| 448 delivers on time with little GPU headroom | 15.68 → 3 | 465.0 → 456.5 | 7.19 → 5.90 |
| 448 is fast but 512 always fails | 17.88 → 14.04 | 465.4 → 463.1 | 7.87 → 9.87 |
| 1080p ceiling with slow delivery | 15.48 → 2 | 458.5 → 449.5 | 4.39 → 3.52 |

Waiting longer can delay recovery and leave a smaller mask active for more of the call. It does not change the output resolution directly. The camera can still try a larger model after conditions improve.

## Complete calls

Two visible Edge pages on the laptop shared resources for capture, sender preview, hardware H.264 encoding, decoding and display. The sender used a local 1080p30 input and Low blur with auto contrast and white balance. The noisy fixture added synthetic grain to the same video and enabled grain reduction. The viewer alternated between widths of 1,920 and 480 pixels. We repeated the tests with the reverse order. Each call contributed eight 30-second windows after settling.

Each cell below gives the control followed by the candidate with both the new controller and the experimental shaders. Delay is the mean of the windows' median estimated capture-to-display times. CPU time per displayed frame includes both pages and supporting browser processes.

| Output and input | Calls per version | Sent fps | Displayed fps | Delay in ms | CPU ms per frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| 720p standard | 2 | 29.93 → 29.89 | 29.66 → 29.20 | 51.32 → 57.29 | 33.02 → 33.68 |
| 720p noisy | 4 | 29.92 → 29.93 | 29.34 → 29.39 | 57.60 → 57.17 | 34.15 → 33.95 |
| 1080p standard | 2 | 29.82 → 29.85 | 28.57 → 27.83 | 81.35 → 81.87 | 47.52 → 47.15 |
| 1080p noisy, initial | 4 | 29.93 → 29.88 | 28.51 → 27.80 | 77.99 → 84.43 | 46.19 → 49.19 |
| 1080p noisy, repeat | 4 | 29.96 → 29.94 | 28.91 → 28.45 | 74.31 → 76.24 | 44.68 → 45.69 |
| 1080p noisy, both rounds | 8 | 29.95 → 29.91 | 28.71 → 28.13 | 76.15 → 80.34 | 45.44 → 47.44 |

The first 24 calls included four noisy 1080p calls per version. We repeated those eight because the candidate lost frames. Across both rounds of noisy 1080p playback, the video element dropped 2,383 of 57,519 control frames and 3,436 of 57,450 candidate frames. All 32 compared calls held their requested output resolution and reported zero RTP frame drops and zero packet loss.

The noisy runs used the same grid throughout each call, 640 for 720p and 448 for 1080p. The new recovery rule never had to act during those steady calls. The gains from standalone rendering did not carry through to playback. Shared GPU scheduling and other activity on the laptop affect the results. This test cannot pinpoint the reason for the extra display drops.

The [call summaries](measurements/camera34.csv) and [30-second windows](measurements/playback34.csv) use passes 0 to 3 for the first series, 4 to 7 for the repeats and 8 for final checks. An `again` suffix marks a second run of the same condition within a pass. Short-lived processes may be missed by the CPU counter. The Windows package power counter includes unrelated work on this laptop. These measurements cannot establish battery savings.

**Final build check.** After reverting the shader experiment, we ran two more four-minute calls with grain reduction. The selected build held the 448 mask and sent 29.84 fps at 1080p. The local receiver displayed 27.48 fps and dropped 565 of 7,162 frames. At 720p the mask remained at 640, with 29.90 sent and 28.08 displayed fps. The receiver dropped 439 of 7,179 frames. Neither reported packet loss or RTP frame drops. These unpaired checks ran slower than most earlier calls. There was no controller switch in either run, so the checks do not measure the benefits of the new retry rule. Sustained 30 fps presentation remains an open issue on this laptop.

## Benchmark-only shader changes

The [packed34 experiment](packed34.mjs) applies these changes to the pinned control inside the test page.

* The last Small layer reads guide colors once per 18 × 18 tile, including the one-pixel border around the 16 × 16 output. The same workgroup already reconstructed two features there. Neighboring pixels now reuse those colors. The old layer read up to nine colors per pixel. This adds 2,592 bytes of local workgroup storage and no persistent GPU buffer or CPU readback.
* The pointwise and decoder kernels can now share a 64-thread group across output planes. We use this layout only when a separate plane would leave at least one eighth of the threads idle. Combining fuller planes was slower at 640 × 384. The order of the arithmetic and the learned weights are unchanged.

| Grid | Guide reads before | Guide reads after | Fewer workgroups per frame |
| --- | ---: | ---: | ---: |
| 448 × 256 | 1,027,972 | 143,572 | 122 |
| 512 × 288 | 1,322,308 | 184,828 | 324 |
| 640 × 384 | 2,205,700 | 308,740 | 0 |

The 86% reduction counts logical reads of a single array in the last layer. Caches and compiler optimizations affect actual memory traffic. For width `w` and height `h`, each divisible by 16, the counts are `(3w - 2)(3h - 2)` and `(18w/16 - 2)(18h/16 - 2)`. We counted workgroups at the dispatch calls. All of the removed groups had 64 threads.

## Fixed-grid rendering

On each grid, both renderers saw the same eight 1080p I420 frames with a fixed, non-neutral color correction and Low blur. One fixture included simulated camera noise and enabled grain reduction. Each comparison alternated the order of 100 paired eight-frame batches after two warmups. Timings include the wait for GPU completion at the end of each batch. They exclude capture, WebRTC and display.

Each cell shows the median paired time saved and how often the candidate finished first. The [summary](measurements/gpu34.csv) and [1,200 batch pairs](measurements/pairs34.csv) include milliseconds per frame.

| Output and input | 448 × 256 | 512 × 288 | 640 × 384 |
| --- | ---: | ---: | ---: |
| 720p with grain reduction | 1.89%, 65/100 | 1.87%, 74/100 | 1.82%, 72/100 |
| 1080p with grain reduction | 1.49%, 65/100 | 0.98%, 57/100 | 1.98%, 73/100 |
| 720p without grain reduction | 1.94%, 69/100 | 2.04%, 67/100 | 0.64%, 58/100 |
| 1080p without grain reduction | 2.49%, 69/100 | 1.71%, 71/100 | 2.29%, 78/100 |

The improvements are small. For example, the two medians for 1080p with grain reduction at 448 were 4.66 and 4.57 ms. The equivalent 720p run took 6.46 and 6.39 ms because it included the worker's canvas resize. Both sides started from a 1080p source. A camera delivering native 720p can skip that step.

[Separate GPU timestamps](measurements/passes34.csv) showed faster final guide processing on each tested grid. Overall timings varied more between separate runs than within paired batches. Profiling individual layers also introduces extra pass boundaries. The figures above use the ordinary render path.

All 96 I420 frame comparisons matched exactly in raw model output and rendered color. So did another [576 comparisons](measurements/parity34.csv) covering portrait crops and landscape, 12 labeled scenes, movement, blur and replacement. These checks compare each grid to its previous implementation. Switching grids under load can still change segmentation.

We also tried estimating noise in a separate compute pass, unrolling the noise sampling loop, different sampler offsets and several shared-memory layouts. Those alternatives were less consistent or changed pixels. Expanding the existing pacing adjustment beyond image-only grain reduction failed to give a clear playback benefit. We kept the existing filter and clock.

## Reproduction

Run from `meet` in a full checkout with Node, Playwright and a hardware WebGPU browser. We used Edge 159.0.4402.78 with [VCD clip 6](webcam.md), [a noisy copy](noise21.md) and the [labeled frames](STUDY18.md). Use the 1080p30 I420 conversion in Study 18 and the ffmpeg noise filter in Study 21. Set `HD`, `PLAYWRIGHT_PATH` and `CHROME_PATH` as appropriate. Start each mode with a fresh environment.

* For rendering, set `STUDY34=1` to select the control revision. Set `STUDY33=1` for paired color correction, `LEVEL=low`, `YUV21=1`, `NFRAMES=8`, `ROUNDS=100`, `BATCH=8` and `OUTPUT_HEIGHT=720` or `1080`. Set `TEST_CAMERA` to the standard I420 fixture or the noisy fixture with `GRAIN33=1`. Run `node benchmarks/hd/gpu21.mjs compare 448,512,640 packed34`. For the noisy fixture use `profile` with 36 rounds or `layers` with 42 rounds for timestamps.
* For frame comparisons keep the same revision and color settings. Use `quality`, `OUTPUT_HEIGHT=720`, `YUV21=0`, `LABELS21=1`, `NFRAMES=4` and `SCENES21=111,112,114,115,127,137,139,141,144,154,156,13`. With `FIRST27=12`, use video frames, grain reduction and Low blur in each orientation. With `FIRST27=32`, use bitmaps, Very low blur with grain reduction in landscape and replacement without grain reduction in portrait. The flags are `VIDEO21`, `GRAIN33`, `PORTRAIT` and `LEVEL`.
* For calls use `node benchmarks/hd/call21.mjs release+hardware+seed2200+auto+color24`. Append `+noise` for the noisy recording. Add `+before34` for the control or `+packed34` for the experimental candidate. Omit both to test the selected release. Set `TEST_CAMERA`, `HEIGHT19=720` or `1080`, `RECEIVER19=adaptive`, `DECODER22=1`, `ENERGY21=1`, `BLUR19=low`, `WINDOWS19=2`, `WINDOW19_MS=30000` and `PLAYOUT26=auto,auto,auto,auto`. Repeat with `REVERSE19=1` for the opposite view order.
* Run `node benchmarks/hd/controller34.mjs` for the deterministic simulations. `npm run test:shaders`, `npm run test:grain` and `npm run test:background` exercise the WebGPU and WebGL 2 renderers, synthetic grain reduction and camera controls.
