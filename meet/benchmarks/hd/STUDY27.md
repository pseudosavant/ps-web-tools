# Room to Meet 0.9.0 camera tests

## What can you see?

Use **Settings → Camera → Reduce camera grain** for a grainy HD feed. It starts off. Auto contrast and Auto white balance still start on. If the camera or the browser already removes most of the grain, the image can stay nearly identical. Compression can hide the difference at the receiving end.

The earlier filter used a single threshold for brightness and color. A local calculation at the old sample positions predicted no activation in 300 frames of the reference recording. It predicted full activation in all 300 with strong noise added. A browser check on an I420 test chart confirmed the blind spot at lower levels. At noise level 2, version 0.8.0 returned the same values as the untreated feed. This is a plausible explanation for a subtle effect. We did not sample the user's webcam.

## Method

We used Microsoft Edge 159.0.4402.78 on a Windows laptop with a Ryzen 5 5500U and integrated Radeon graphics. All camera inputs were generated or prerecorded. Chromium's test capture device provided a repeatable live 1920 × 1080 stream at 30 fps. No microphone, physical camera, public room, public discovery relay or second device was involved.

* The chart has flat areas, colored blocks, moving steps and fine stripes. Its 4:2:0 planes have independent noise. The level is the approximate standard deviation in 8-bit codes. Other runs isolate brightness or color noise, or add low frequency color patches.
* The recorded tests use a reference clip and excerpts from the [Microsoft Video Conferencing Dataset](https://github.com/microsoft/VCD). The reference itself can include sensor and compression artifacts. For a known target, we compare each noisy frame to its original with identical color adjustment and no added noise. We cannot measure the original camera's true noise against an unknown clean scene.
* The sensor simulation increases brightness noise in darker pixels and adds both fine and coarse color noise. The dim test first reduces contrast to 59% and applies a 1.65× correction to the output. The matched test uses the actual 1080p noisy recording from the call benchmark. Its measured noise standard deviation over the first 12 frames was about 5.8 codes in both brightness and color.
* Quality tests read back the center 896 × 360 of the full output. The static score is the root mean square RGB error, in codes from 0 to 255. We use pixels where the reference brightness changed by at most 3 and the right and lower neighbors differ by less than 4. Flicker measures the frame-to-frame change in the brightness error there. Lower is better for both.
* Motion error uses brightness changes greater than 8 codes. Strong-edge retention compares the filtered and reference gradients. The lag estimate projects the residual on the difference between the previous and current reference. Spatial smoothing can also affect this number. A positive value alone does not establish a visible trail. We separately check changes greater than 28 codes, reversals, fine lines and abrupt scene cuts.
* GPU timestamps cover the applicable render passes. Batch measurements include submission, presentation to a bitmap and a final wait. They exclude the encoder and the receiver. Calls use separate counters with no readback of camera pixels. A cadence above 30 in a short interval reflects window boundaries. The configured maximum remains 30 fps.
* Browser CPU is the total process CPU seconds divided by wall seconds for both endpoints. The Windows package energy counter also includes other work on this computer. Memory figures describe explicit surfaces or calculated traffic before caches, compression and driver padding. These tests do not measure physical bus traffic or battery life.

## Why we tried a single-frame alternative

The first candidate used a second render target on desktop WebGPU. The RGB channels held the stabilized color and alpha held neighborhood brightness. A sharp change at the center or in its surroundings rejected history. Two 8-bit surfaces for alternating frames cost 15.82 MiB at 1080p. A single storage buffer halved this space but made the shader slower. The background modes always used current-frame color only.

The first call series alternated the order of 0.8.0 and this candidate in four pairs per input. Each call included four playback windows of 6.5 seconds, with the tile at 1920, 480, 480 and 1920 pixels wide. The color controls and grain reduction were enabled. All 16 calls stayed at 1080p. These are run medians except for the drop counts, which are totals. Each run's delay is the median of the four window medians.

| Input and filter | Sent fps | Displayed fps | Element drops | Capture to display | Encoder | CPU cores |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ordinary, 0.8.0 | 30.00 | 29.82 | 30 / 3,125 | 98 ms | 28.0 ms | 1.73 |
| Ordinary, first candidate | 29.98 | 29.66 | 127 / 3,122 | 115 ms | 29.0 ms | 1.82 |
| Noisy, 0.8.0 | 29.99 | 29.94 | 16 / 3,127 | 111 ms | 33.7 ms | 1.89 |
| Noisy, first candidate | 29.69 | 29.64 | 35 / 3,111 | 166 ms | 38.8 ms | 2.01 |

One ordinary call, paired-10, accounts for 105 of the 127 element drops. Edge decoded 782 frames and reported no RTP frame drops in those windows. The worker took 2.2 ms at the 95th percentile. Sender gaps were below 50 ms. Despite that, only about 26 fps were visible. There is no evidence that all missing frames were lost in the grain shader. Scheduling and presentation on a machine running both endpoints matter. This result also explains why sender fps alone is an inadequate test.

All calls used hardware H.264. The package counter was near 9.8 W. The same baseline took different amounts of time in later trials. Compare adjacent variants within a series. Avoid ranking separate series by their absolute latency.

## What another person receives

We ran 48 additional H.264 loopbacks followed by 12 more with the final renderer. These tests compare decoded pictures, separate from the playback timings above. We marked each of 24 source frames with a small counter. A readback of two out of every seven decoded frames matched 51 or 52 pictures to their references over six seconds. We excluded the marker from scoring. Both treatments and the control always used the same marker. Each row below is the median of two runs, one in each order. These short loops can compress differently from a sustained, changing conversation.

The first set requested Main profile directly. On this laptop that path frequently used QP 51, even on loopback. The matched recording averaged only about 290 kbps. Under those conditions motion error reached 19 codes and the encoder hid most differences. For the second set we forced the same staged bitrate and profile change as the playback benchmark. During a regular meeting the app only tries recovery when it detects a problem. This release leaves encoder selection alone.

These are the recovered runs. Single uses the first implementation of the 0.9.0 single-frame filter. Temporal uses the second output surface with a history check around the current pixel. Higher edge retention is better up to 100%.

| Input | Filter | Mbps | Static error | Flicker | Motion error | Edge retention |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Matched | Off | 2.24 | 3.17 | 1.42 | 4.50 | 95.7% |
| Matched | 0.8.0 | 2.20 | 2.86 | 1.19 | 4.08 | 96.0% |
| Matched | Single | 2.17 | 2.86 | 1.15 | 4.05 | 96.1% |
| Matched | Temporal | 2.18 | 2.86 | 1.16 | 4.01 | 95.9% |
| Dim, level 3 | Off | 2.23 | 6.10 | 1.50 | 6.13 | 87.6% |
| Dim, level 3 | 0.8.0 | 2.23 | 5.72 | 1.43 | 5.83 | 88.1% |
| Dim, level 3 | Single | 2.22 | 4.27 | 1.29 | 4.67 | 91.6% |
| Dim, level 3 | Temporal | 2.21 | 3.62 | 1.19 | 4.15 | 93.1% |
| Dim, level 5 | Off | 2.28 | 10.50 | 2.28 | 10.07 | 67.9% |
| Dim, level 5 | 0.8.0 | 2.31 | 8.88 | 2.03 | 7.91 | 74.8% |
| Dim, level 5 | Single | 2.24 | 6.89 | 1.71 | 5.89 | 83.4% |
| Dim, level 5 | Temporal | 1.96 | 5.60 | 1.50 | 5.07 | 87.4% |

Single cut static error in the dim tests by 25% and 22% compared with 0.8.0. Moving regions improved by 20% and 26%. The more expensive temporal filter did better in both dim tests. On the matched recording, all three filters had essentially the same static error. Some people will see a much larger improvement in their preview than at the other end of a call. Repeating the two-way comparison after optimizing the shader confirmed this result. On the matched input, static error was 2.841 in 0.8.0 and 2.844 in 0.9.0. In dim light it went from 5.73 to 4.27 and from 8.90 to 6.87, reductions of 25% and 23%. See [decoded measurements](measurements/received27.csv).


## Copies, scheduling and framing

**Color correction.** When the camera supplies a directly importable frame and only color correction is on, WebGPU can now take the 64 × 36 light and color sample from the camera itself. On evenly divisible 720p and 1080p inputs this takes two render passes on a sampling frame, down from three. Direct conversion still handles the other frames in one pass. The sample quantizes each tap before averaging. The output and every probe byte matched the two-pass color path with its separate probe. Three alternative rounding rules changed some samples by one code.

The renderer drops its full-size intermediate after direct metering works. At 1080p this frees a 7.91 MiB texture. Avoiding its write and read on the roughly two samples per second removes about 32 MiB/s of nominal traffic. The camera reader can also release its private startup canvas once frames move directly into the worker. Neither change removes the presentation surface. We tested bitmap startup, a change to portrait, a non-integral sampling grid, a return to landscape, a failed external import and a resize. Recreating the texture on demand preserved the output dimensions and color. Timing differences in the sampling benchmark were small and inconsistent. The repeatable gains are fewer passes and fewer live surfaces.

**Resizing 1080p capture to 720p.** In isolation a direct GPU resize lowered median time from 4.37 to 1.04 ms on recorded input. Exact loads and bilinear sampling each matched every one of the 55,296,000 channel values across the synthetic and recorded tests. Both won all 24 timing pairs on both sources. Playback told a different story in 12 calls. With color only the worker went from 1.75 to 1.15 ms, while displayed cadence fell from 28.09 to 26.58 fps. With blur, playback fell from 28.90 to 27.10 fps. Noisy blur sent 26.44 instead of 28.71 fps. All three cases had higher median delay. We kept the existing resize path.

**Frame timing.** We tried the existing camera pacing logic on more 720p calls, switching it on and off within eight calls. Each case had eight playback windows of 5.4 seconds per setting. Color alone displayed 28.13 fps without it and 28.25 with it. Blur displayed 29.53 and 28.49. One slow call accounted for most of the difference with blur. The evidence did not support extending the delay to these calls.

**Framing.** We tried copying the padded border as part of the detector input, copying whole 32-bit pixels, and a canvas optimized for readback. The first two had mixed timing results across three rounds of 48 pairs at each of three positions. The readback option changed the input and failed the comparison. We kept the existing framing and motion behavior. See the [individual passes](measurements/camera-passes27.csv) and [playback windows](measurements/playback27.csv).

## Background and edge detail

The public control is gone. The app still checks device support, chooses WebGPU or WebGL 2, and varies mask resolution with frame delivery and workload. This resolution describes the foreground estimate. It is separate from the video size sent to the other person. A manual choice saved by an older version no longer forces a renderer or model.

**XL stays in the lab.** We tried the larger WebGPU model in two 0.8.0 adaptive calls. Both dropped to 720p and sent about 27.5 fps. Two further runs kept 1080p output fixed and ran the 1024 × 640 model with the new filter. They sent 29.38 and 29.82 fps. They displayed 28.50 and 27.67 fps, with 135 and 122 ms of median delay. We did not see enough headroom to justify automatically downloading and running XL. Both regular backends remain available. XL can still be exercised in the local browser tests.

We measured the opacity texture that the compositor reads, including its temporal correction. The [12 labeled VRM-10K clips](STUDY18.md) are composites. This round uses them for development and validation. The portrait test takes a center crop of the input and applies the same crop to its reference. The scores below use opacity error at the mask grid, in percentage points. Edges have reference opacity between 5% and 95%. Moving pixels change by more than ten points. We also count large errors on nearly opaque or nearly transparent pixels, where the absolute error exceeds 50 points.

**Smaller textures.** A pair of masks stores opacity and three channels of guide color. Keeping them in normalized bytes on the 448 × 256 and 512 × 288 packed WebGPU paths saves 0.875 and 1.125 MiB respectively. The network still computes the same output before storage. Median paired time fell by 1.05% and 1.37%, with 14 and 15 wins out of 22. This is a small timing difference. The allocation reduction holds even when the timing does not improve.

Across 120 landscape and 144 portrait frames per size, the average change in the rendered picture was below 0.003 on a 255-code scale. The largest single-channel difference was 8. Overall opacity error moved by less than 0.001 percentage points. These two sizes join the existing 640 and 1024 paths that already store normalized bytes. Other renderers retain their existing precision.

**A faster fallback we held back.** At 384 × 224 a packed integer version cut median paired time by 64% and won 22 out of 22 pairs on recorded I420 input. The change also activates the learned temporal correction that other packed paths use. Across 240 landscape frames, error on moving pixels improved from 30.17 to 28.61 points. Overall error increased from 3.686 to 3.712. On 192 portrait frames it increased from 4.044 to 4.121. We measured raw predictions separately to isolate the benefit of the learned correction.

We tried fitting each row's scale to the rounded coefficients, adding penalties on the row sum, changing just one family of layers, and searching 12 possible scales per row. We then checked later frames 30 through 43 from each excerpt, resetting history between scenes. These use the same subjects as the earlier frames.

| Kernel at 384 | Landscape error | Portrait error | Portrait moving error |
| --- | ---: | ---: | ---: |
| Existing floating point | 3.339 | 3.798 | 29.44 |
| Packed | 3.287 | 3.954 | 28.17 |
| Packed with row sum fit | 3.283 | 3.861 | 28.02 |
| Packed with scale search | 3.435 | 3.560 | 27.26 |

The simple packed version increased overall error by 1.94 points on one portrait clip. The scale search improved that average across all portrait clips but introduced more large background errors in both orientations. No candidate was a consistent improvement. The 384 path stays unchanged. Four additional calls forced that resolution to compare costs. The two packed runs used 1.37 cores and 70 ms median capture to display. The two floating-point runs used 1.77 cores and 121 ms. This makes the packed approach worth further study on independent portraits. See [timing pairs](measurements/mask-timing27.csv), [opacity tests](measurements/mask-quality27.csv) and [individual clips](measurements/mask-scenes27.csv).

## A stronger filter with no frame history

The filter now checks brightness and color independently. It samples 96 sites, including widely spaced pairs for broader color patches. Inside one render pass it smooths brightness along the quieter axis. On flat surfaces it reuses the wider color samples for brightness. A difference in curvature protects narrow lines. The frame carries its own noise estimate, so a cut, a rotation or a gap in capture cannot pull color from an earlier frame.

On the clean chart the release changed no pixels. All the scores below matched on WebGL 2 and WebGPU. Fine contrast is the response to dim stripes with 2, 4 and 8 pixel periods. A value of 100% would reproduce their original contrast.

| Noise | Static RGB error in 0.8.0 | Static RGB error in 0.9.0 | Strong edges in 0.8.0 and 0.9.0 | Fine contrast in 0.8.0 and 0.9.0 |
| --- | ---: | ---: | ---: | ---: |
| 2 | 3.15 | 1.57 | 99.6% / 99.6% | 102% / 98% |
| 4 | 3.80 | 2.91 | 98.2% / 98.9% | 88% / 84% |
| 6 | 6.00 | 4.27 | 97.4% / 97.5% | 86% / 72% |

The last column is a real tradeoff. Under strong noise, very fine, low-contrast texture can look softer. Shorter sampling distances recovered some faint contrast, but left more noise and flicker on actual footage with added grain. The opt-in filter still bypasses camera inputs below 720p. When a background is active it avoids uncertain edges and the replacement image.

We tried moving frame-wide calculations to the vertices, issuing neighboring reads earlier, removing a branch and changing the coordinate arithmetic. Scaling energy into units of noise made the thresholds constant. Combined with explicit diagonal offsets it reduced the time of the filter pass on the noisy recording by a median 15.6% in 16 pairs against the initial single-frame candidate, with 13 wins. We retained the branch that skips four reads on brightness-only noise. A separate run of the completed renderer found a smaller benefit. Here are the final GPU medians on the matched recording.

| Filter | GPU time per frame including conversion | Final pass | Batch time per frame |
| --- | ---: | ---: | ---: |
| Color only | 0.45 ms | 0.45 ms | 4.65 ms |
| 0.8.0 | 1.26 ms | 0.85 ms | 5.34 ms |
| First single-frame candidate | 2.01 ms | 1.59 ms | 5.76 ms |
| 0.9.0 | 1.92 ms | 1.49 ms | 5.59 ms |
| Temporal | 2.43 ms | 2.01 ms | 6.11 ms |

This is an additional 0.66 ms of GPU work relative to 0.8.0 on that recording when grain reduction is on. It has no recurring cost for callers who leave it off. The [quality trials](measurements/grain-trials27.csv) and [GPU runs](measurements/grain-gpu27.csv) include the alternatives. Timing varies with clock speed, input and device load.

## Fourteen recorded webcams

We decoded 18 consecutive frames from each recording at 1080p and 720p. These are excerpts from the same 14 videos in the [webcam study](webcam.md). Each camera, resolution and noise variant contributes one result. We tested two levels each of the sensor and dim simulations, plus the recording without extra noise. This gives 112 noisy comparisons and 28 unaltered inputs. The different resolutions and noise levels share scenes. Treat them as repeated tests.

| Group | Comparisons | Median reduction in static error | Median reduction in flicker | Median reduction in motion error |
| --- | ---: | ---: | ---: | ---: |
| 1080p | 56 | 30.9% | 41.8% | 10.7% |
| 720p | 56 | 29.6% | 38.1% | 8.9% |
| Sensor noise | 56 | 31.1% | 43.2% | 7.6% |
| Dim with contrast correction | 56 | 27.7% | 38.3% | 11.3% |
| All noisy inputs, 0.9.0 | 112 | 30.4% | 38.9% | 10.0% |
| All noisy inputs, temporal prototype | 112 | 37.3% | 48.1% | 8.3% |

Static error and flicker fell in all 112 cases compared with 0.8.0. Motion error fell in 103. The worst increase was from 2.96 to 3.24 codes on clip 13 at 720p. For comparison, the temporal prototype's largest relative increase in motion error was 24%. The single-frame version cannot carry a trail of earlier frames. Smoothing still changes the current edge. The median change in strong-edge retention was −0.82 percentage points. The largest loss was 8.25 points on clip 3 with strong simulated noise and contrast expansion.

The simulated improvements are not an estimate for every webcam. On the 28 unaltered, already compressed recordings we had no clean reference. We measured residual brightness and color variation in quiet 8 × 8 blocks after removing the change in each block's mean. The median change in either measure was zero. The new filter left 12 inputs unchanged. The largest drop in brightness variation was about 21%. Small color changes can go either way at this noise floor. See [per-clip results](measurements/grain-clips27.csv).

### Hardest 1080p cases after compression

We picked the three inputs with the greatest 1080p edge loss in the preview and the input with the largest relative increase in motion error. These are deliberately difficult examples. We ran 16 further loopbacks, reversing the order of the two releases. The test uses 24 source frames so that the counter samples every position, including the first 18 from the preview. Columns show 0.8.0 followed by 0.9.0.

| Clip and noise | Static RGB error | Motion error | Edge retention | Mbps |
| --- | ---: | ---: | ---: | ---: |
| 3, dim 5 | 7.49 / 5.98 | 7.27 / 6.63 | 66.1% / 66.6% | 2.23 / 2.23 |
| 10, dim 5 | 8.41 / 6.62 | 7.49 / 5.70 | 50.8% / 63.2% | 2.31 / 2.28 |
| 2, dim 5 | 8.56 / 6.71 | 13.70 / 10.43 | 61.9% / 70.1% | 2.26 / 2.26 |
| 13, sensor 3 | 3.56 / 3.86 | 6.12 / 6.04 | 96.2% / 95.5% | 2.24 / 2.22 |

After compression, the three dim clips held at least as much edge contrast and had less static error. The milder sensor test on clip 13 had slightly less flicker but worse static error. This is another reason to let people choose whether to enable the filter.

## Full calls with the release renderer

The final series used the same four pairs per input, the same playback windows and the same tile widths as the first series. Order was reversed in alternate pairs. All 16 calls stayed at 1920 × 1080. Hardware H.264 used about 2.2 Mbps in each group.

| Camera grain and color | Sent fps | Displayed fps | Element drops | Capture to display | Encoder | CPU cores |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ordinary, 0.8.0 | 30.02 | 29.76 | 115 / 3,124 | 94 ms | 21.6 ms | 1.47 |
| Ordinary, 0.9.0 | 30.00 | 29.71 | 30 / 3,121 | 81 ms | 18.8 ms | 1.33 |
| Noisy, 0.8.0 | 30.01 | 28.22 | 178 / 3,120 | 88 ms | 18.5 ms | 1.34 |
| Noisy, 0.9.0 | 30.02 | 29.92 | 15 / 3,127 | 82 ms | 19.0 ms | 1.36 |

Across the eight calls per version, median sender cadence was 30.01 fps in both. Median displayed cadence was 29.72 fps before and 29.78 after. Median CPU usage was 1.36 and 1.35 cores. Package power was about 9.7 W for both. We see no convincing change in energy use. Individual 0.9.0 calls ranged from 29.69 to 30.03 displayed fps. Three 0.8.0 calls fell below 27 displayed fps and accounted for 265 of the 293 element drops. They sent and decoded close to 30 fps. No packets or RTP frames were reported lost in these runs. The final version had 45 element drops. The small number of slow runs and their irregular occurrence make it unsafe to conclude that the new version eliminates presentation stalls.

### Camera with other effects

We also used shorter 4.9 and 4.5 second playback windows to check the default camera and combinations of effects. These are the combined and confirm runs. We kept all runs, including cases where the app lowered output resolution.

| Processing | Runs per version | Displayed fps in 0.8.0 | Displayed fps in 0.9.0 | 1080p throughout in 0.9.0 |
| --- | ---: | ---: | ---: | ---: |
| Color only | 4 | 29.55 | 29.51 | 4 of 4 |
| Color, blur and grain filter | 2 | 28.51 | 29.45 | 2 of 2 |
| Same effects on noisy input | 4 | 29.75 | 29.90 | 3 of 4 |

One color-only 0.9.0 run lost 84 frames at the element. The median for that group was almost unchanged. The 0.9.0 noisy blur exception moved from 720p to 1080p and back to 720p. It displayed 26.45 fps. A median close to 30 can obscure that behavior. All 10 control calls retained 1080p in this particular set.

For longer runs we measured four 25-second windows per call. All cases had automatic contrast and white balance enabled. The grain setting was off for the default camera. The other cases used the stronger filter.

| Input | Sent fps | Displayed fps | Element drops | Median delay | Cores | Output |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Default camera | 29.98 | 29.83 | 18 / 3,001 | 79 ms | 1.44 | 1080p |
| Noisy camera | 29.97 | 29.67 | 31 / 2,998 | 80 ms | 1.48 | 1080p |
| Ordinary camera with blur | 29.92 | 29.56 | 36 / 2,992 | 73 ms | 1.41 | 1080p |
| Noisy camera with blur | 28.30 | 27.69 | 69 / 2,839 | 113 ms | 1.56 | 1080p and 720p |

In the last case the output stepped down twice and recovered twice. We ran three more 100-second comparisons with the same noisy input.

* Version 0.8.0 sent 28.61 fps and displayed 28.26. It switched to 720p and back to 1080p.
* An alternative that excluded one-time shader compilation from delivery measurements sent 29.32 fps and displayed 28.33. It held 1080p but spent time on the 384 mask and had higher CPU use.
* The unmodified release candidate sent 30.00 fps and displayed 29.45. It held 1080p and a 448 mask.

We kept the existing adaptation rules. Neither the original dip nor the improvement in the repeat establishes a reliable difference. The combined workload has less headroom on this laptop. Keeping the default 720p ceiling for backgrounds gives most users a more conservative starting point.

The [call summary](measurements/calls27.csv) includes 105 runs and the [window data](measurements/playback27.csv) include 420 playback windows. These are comparisons on one laptop. Network congestion, different camera drivers, thermal conditions, hardware encoders and two independent devices can change the result considerably.

## Repeating the tests

Run from `meet/` with Git history, Node and a local Playwright install. Use `PLAYWRIGHT_PATH` for a separate Playwright installation and `CHROME_PATH` for the browser executable. Use hardware acceleration for GPU timing. Run one browser benchmark at a time. The test harness serves modules from disk to an isolated browser. The older graph comes from commit `d8b8004`. The preliminary history renderer is fixed at `2158ad4`.

* Run `npm test`, `npm run test:grain`, `npm run test:background`, `npm run test:framing`, `npm run test:shaders`, `npm run test:call` and `npm run test:update`. The grain check uses generated I420 frames. It tests filtering, mean color, a hard cut, a restart, a timestamp reversal, a gap, portrait input and the low-resolution bypass.
* Use `node benchmarks/hd/grain27.mjs` for the chart. `API27` takes `webgpu`, `webgl` or both separated by a comma. Set `CASES27=off,old,release`, `SETS27=0,2,4,6` and `FRAMES27=14`. Use `TASK27=timing` on WebGPU for 16 alternating batches after three warmups. Set `TASK27=view` and `SHEET27` to a local filename prefix for a comparison of simulated noise on a drawing.
* `spatial` and `temporal` use the preliminary renderer with history disabled and enabled. The tables use `kernel-lift` for the optimized temporal candidate and `kernel-lift-broad-lock-accent-spatial` for the first single-frame candidate. The GPU measurements label the latter `firstSpatial` in later tests. Earlier `historyPrototype` entries predate the optimizations. See [kernel variants](kernel27.mjs) and [earlier trials](grain27-trials.mjs).
* For recorded input use `REAL27=1`. Point `TEST_CAMERA` to an 8-bit 4:2:0 Y4M file, set `HEIGHT27` to 720 or 1080 and use `KIND27=dim` with `GAIN27=1.65` or `KIND27=sensor` with `GAIN27=1`. For the matched case set `KIND27=matched`, `SETS27=6` and `NOISY27` to a frame-aligned noisy copy. The [recording notes](webcam.md) identify the clips. The data files here contain scores only.
* The H.264 image check uses `TASK27=rtc`, `API27=webgpu`, `REAL27=1`, `FRAMES27=24`, `MS27=6000`, `RATE27=3500000`. Run with and without `RECOVER27=1`. Use `START27` values of 88 for matched, 90 for dim level 3 and 105 for dim level 5. The [decoded data](measurements/received27.csv) distinguish the preliminary single-frame runs from the final `shippedRTC` checks.
* For color correction set `DIRECT27=release`, `METER26=1`, `HEIGHT27=1080` and run `node benchmarks/hd/color25.mjs`. Repeat with 720. These runs force a light and color sample on every frame.
* For the mask checks follow the [holdout preparation](STUDY18.md) and set `HD` to the lab directory. Use `STUDY27=1`, `STORED27=1`, `LABELS21=1`, `SCENES21=111,112,114,115,127,137,139,141,144,154,156,13`, `NFRAMES=14` and `FIRST27=30`. Run `node benchmarks/hd/gpu21.mjs quality 384 tiny tiny+fitDC tiny+searchSum`. Repeat with `PORTRAIT=1`. Use `node benchmarks/hd/gpu21.mjs quality 448,512 mask27` for the smaller textures. Clear the quality settings for timing.
* Follow the [0.8.0 playback procedure](STUDY26.md#repeating-the-measurements) with the window lengths listed above. Use `+before27` for 0.8.0 and `+lab27` for the first temporal prototype. Use `+auto` for the public blur path. Historical XL experiments explicitly request their own paths. The [call data](measurements/calls27.csv) include the options and output sizes. `paired` and `resize` trials were run before the final shader change. Their unmodified control on the development branch corresponds to `+lab27`.
