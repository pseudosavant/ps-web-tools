# Room to Meet 0.2.0 camera experiments

December 22, 2026 · Edge 159.0.4402.55 · Ryzen 5 5500U with integrated Radeon graphics

**[Compare background flicker](https://pseudosavant.github.io/ps-web-tools/meet/benchmarks/hd/noise20.html)** or **[try gentle framing](https://pseudosavant.github.io/ps-web-tools/meet/benchmarks/hd/framing20.html)**. Both are camera-free demos. The first uses the released WebGL blur. The second illustrates an experiment that is separate from live calls.

## What ships

Settings opens on Camera. Audio, Display and More follow it. More includes language, privacy help and keyboard shortcuts. The camera page puts the effect beside the relevant controls and collapses outgoing limits on narrow screens.

Automatic edge detail uses the existing capability check instead of asking the user to compare renderers. On supported desktops it prefers packed WebGPU and can step up to the 640 × 384 mask at 720p. It can use the same mask on desktop WebGL 2. The controller still checks the source dimensions, processing time and delivered frame rate. At 1080p it reserves more of the budget for encoding by limiting the automatic mask to 512 × 288 on WebGPU and 448 × 256 on WebGL 2. Previous renderer choices and working fallbacks are retained. XL stays opt-in. It uses the existing weights.

## Moving edges

The [motion study](motion20.md) covers 576 labeled frames from 11 short clips and one two-person stress scene. The same scenes helped choose the settings. These are comparisons on the measured material. They do not establish the gains on new subjects.

The release uses **Hold30** on both packed WebGPU XL grids. It checks the change in local color and opacity. At a moving edge it advances the opacity slightly in the direction of movement. When the picture is quiet it resists small changes. It only changes the current frame's boundary. Neither the correction nor the final colors feed back into the segmentation model.

| Mask | Moving error | Trail error | Two-person trail | Stable contour flicker |
| --- | ---: | ---: | ---: | ---: |
| 1024 × 640 | 24.01 → 23.21 | 19.10 → 17.48 | 16.46 → 14.33 | 1.613 → 1.666 |
| 1280 × 768 | 22.97 → 22.35 | 20.70 → 19.09 | 13.40 → 11.66 | 1.432 → 1.471 |

Scores use opacity points out of 100. Lower is better. The improvement on moving edges came with a small increase in stationary outline flicker. Background grain is a separate effect that we measure below. An 896 × 512 trial lost too much motion detail, especially with two people.

The best balanced offline trial, **latchQuiet**, reduced motion error by 6.5% and trailing opacity by 8.1% while holding average contour flicker almost flat. It uses a correction model trained on restricted research data. Its weights stay outside the app. Matching the two frames' final guided opacity near the boundary is a promising way to approximate this without a separate model.

## What the receiver displayed

The [local test](play20.mjs) uses the [same setup as beta 19](receiver19.md). Two isolated Edge contexts share this laptop. A ten-second 1080p30 recording loops through a fake camera. The sender keeps a 480-pixel preview and sends VP8 over a local WebRTC connection. The receiver changes its video element between 1920 × 1080 and 480 × 270 CSS pixels in full, compact, compact, full order or the reverse. Each block warms for two seconds. The long runs each have twelve ten-second windows. The shorter checks have four six-second windows except for the 720p Low XL checks with four ten-second windows. Runs A and B test the selected decoder. The integrated build validation repeats A with the production code and repeats the 720p Low test.

Displayed fps uses total frames minus playback drops over elapsed time. Decoded fps uses the receiver's WebRTC counter. A 1080p window requires every observed frame size and RTP sample to be 1920 × 1080. Gaps of 100 ms or more between presentation callbacks can also indicate a busy JavaScript thread. These measurements include competition from the local decoder. They omit the full meeting UI, public networks, other devices and sender pressure feedback. Headless browser counters cannot confirm physical screen refresh.

[Per-window observations](measurements/windows20.csv) and [run summaries](measurements/playback20.csv) separate mask size, video dimensions, tile size, playback and delivery. The mask and output timelines record milliseconds from the start and the new width or dimensions. A zero mask width means effects were off.

| Test | Decoded fps | Displayed fps | 1080p windows | Gaps ≥100 ms |
| --- | ---: | ---: | ---: | ---: |
| No effects | 29.99 | 29.74 | 4 / 4 | 1 |
| Automatic forced to WebGL 2, 720p | 28.28 | 27.36 | 0 / 4 | 5 |
| Automatic, 720p | 28.78 | 28.20 | 0 / 4 | 5 |
| Automatic, 1080p allowed | 25.03 | 24.24 | 0 / 4 | 17 |
| Reference XL Very Low, 720p | 29.24 | 28.16 | 0 / 4 | 3 |
| Reference XL Low, 720p | 29.42 | 29.09 | 0 / 4 | 3 |
| Reference XL Low, 1080p allowed A | 28.04 | 26.69 | 2 / 12 | 50 |
| Reference XL Low, 1080p allowed B | 28.30 | 27.11 | 0 / 12 | 50 |
| Single channel, adaptive A | 28.48 | 27.77 | 6 / 12 | 44 |
| Single channel, adaptive B | 29.74 | 29.38 | 12 / 12 | 5 |
| Release validation, XL Low, 1080p allowed | 28.97 | 28.53 | 2 / 12 | 30 |
| Release validation, XL Low, 720p | 29.89 | 29.72 | 0 / 4 | 0 |
| Previous build, fixed XL 1024 | 25.11 | 22.95 | 4 / 4 | 51 |
| Reference, fixed XL 1024 | 25.07 | 22.66 | 4 / 4 | 38 |
| Single channel and four lanes, XL 1024 | 27.74 | 25.82 | 4 / 4 | 20 |
| Repeat with single channel, XL 1024 | 25.57 | 22.53 | 4 / 4 | 43 |
| Repeat with reference, XL 1024 | 24.49 | 20.62 | 4 / 4 | 59 |
| Alternate pacing, XL 1024 | 24.22 | 21.02 | 4 / 4 | 54 |
| Smaller preview, XL 1024 | 25.70 | 22.95 | 4 / 4 | 47 |
| Reference, fixed XL 1280 | 23.41 | 20.37 | 4 / 4 | 79 |
| Single channel and four lanes, XL 1280 | 23.36 | 20.86 | 4 / 4 | 66 |

The goal is at least 29.5 displayed fps in **both** two-minute passes, with every window at 1080p and XL active. This computer got close in one pass. The release decoder kept 1080p for 18 of 24 windows in the first pair of trials. The reference decoder managed two. The new version uses a single opacity channel and writes four pixels per thread. All XL playback here used the **1024 × 640** mask after warmup unless specified otherwise. The controller never promoted the mask to 1280 × 768 in the adaptive runs.

![Displayed frames per second and observed resolution in two adaptive single-channel trials](measurements/playback20.svg)

- **Run A** averaged 27.77 displayed fps, including fallback. It briefly used a 512-wide mask between 8.5 and 18.4 seconds. The first window showed just 18.1 fps and 26 gaps. The final six windows all stayed at 1080p and averaged 29.24 displayed fps with one gap in total.
- **Run B** used the reverse tile order. It reached the XL mask after 1.25 seconds and held 1080p throughout the measured windows. It averaged **29.38 displayed fps**, 29.74 decoded fps and five gaps.
- **Integrated build** reached 29.72 displayed fps at 720p with no 100 ms gaps. The 1080p repeat averaged 28.53 displayed fps with fallback. It held full resolution throughout only two of its twelve windows. Across the three long single-channel tests, 20 of 36 windows stayed entirely at 1080p. This is why the desktop default is still 720p.
- **Reference runs** used the new blur and motion correction with the previous decoder layout. They averaged 26.69 and 27.11 displayed fps, including fallback. Both kept the 1024 × 640 mask after startup. Nine windows mixed video sizes and thirteen stayed at 720p. Only two stayed entirely at 1080p, averaging 25.09 displayed fps.

The single-channel runs came later in the session. These trials cannot separate the change from clock speeds, other work on the laptop or browser scheduling. The isolated shader tests below showed more modest speed differences. The reduced memory requirement is independent of those timing differences.

At 720p with Automatic detail, the default selection reached a 640-pixel mask in 3.2 seconds and held it. The forced WebGL 2 trial also reached 640, then fell back to 512. Allowing 1080p with Automatic switched to 720p after 6.35 seconds. That trial saw a 640-pixel mask only while the output was reduced. These short trials support keeping the automatic choice on this machine. They do not rank the renderers on different hardware.

The fixed XL tests pin both the mask and the 1080p output. The previous build and the reference with the new filters differed by only 0.29 displayed fps on the 1024 grid in single short trials. Relaxing the camera timestamp threshold reduced playback to 21.02 fps. Reducing preview width to 160 moved it to 22.95 fps. Neither trial justifies changing the capture path. The raw camera delivered 29.74 fps. Full-resolution rendering, the frame handoff, encoding and playback all share the same machine.

The single-channel trial used four horizontal lanes in the last stage. It displayed 25.82 fps versus 22.66 fps with the fixed 1024 grid. Reversing test order produced 22.53 versus 20.62. On the fixed 1280 grid the difference was only 0.49 fps. The fixed comparisons are short. The first pair also had other tests in between. They led us to repeat the two long adaptive runs with this change. The controller could still lower resolution or change the grid. A switch to a smaller picture can lift playback without improving 1080p performance.

## Steadier backgrounds at low blur strengths

**[Try the flicker comparison](https://pseudosavant.github.io/ps-web-tools/meet/benchmarks/hd/noise20.html)**. The WebGL 2 demo shows the same simulated noisy room with and without history. Check the change map to highlight frame-to-frame variation. It uses no camera or segmentation model.

The two lightest settings reuse the previous **blurred background** inside the vertical filter. An extra half-precision texture takes about 3.96 MiB at Very Low and 0.99 MiB at Low for 1080p. There is no extra draw pass or CPU readback. Both frames must have more than 99.8% background coverage at the sample. A color change can rapidly lower the previous frame's contribution from 67% to zero. Reconfiguration, explicit resets and gaps of at least 125 ms reject that history. Medium and above keep the previous filter.

[Paired tests](noise20.mjs) used 22 seeded input frames with sensor-like color noise and a changing four-pixel block pattern. A fixed mask separates background and foreground. The first three frames warm up the history. The table reports RMS frame-to-frame red-channel change in a midtone background patch on a 0 to 255 scale. Low scores mean less variation. Timings are median synchronized milliseconds per frame across ten batches of eight frames, reversing trial order each batch. They cover input, fixed mask processing and composition. They exclude network inference, encoding and playback.

| Output and blur | WebGPU change, old → new | WebGL 2 change, old → new | WebGPU ms | WebGL 2 ms |
| --- | ---: | ---: | ---: | ---: |
| 720p Very Low | 1.86 → 0.63 | 1.86 → 0.63 | 2.92 → 3.14 | 1.85 → 1.775 |
| 720p Low | 1.25 → 0.45 | 1.24 → 0.45 | 2.48 → 2.73 | 1.86 → 1.61 |
| 1080p Very Low | 1.55 → 0.54 | 1.55 → 0.54 | 6.225 → 6.63 | 2.88 → 2.91 |
| 1080p Low | 0.99 → 0.32 | 0.99 → 0.33 | 3.50 → 3.50 | 2.75 → 3.20 |

The light filters removed roughly two thirds of the change on this patch. On a darker 1080p background, Very Low changed from 1.47 to 0.55 and Low from 0.87 to 0.47. The Medium control had identical image scores. Even its timings shifted across runs, so small timing differences need caution. These are simulated inputs. A real webcam may apply its own denoising, exposure and sharpening.

History can leave a faint echo. A bar moved five pixels per frame with two contrast levels. At 720p on WebGPU, the strongest trial reduced Low flicker further to 0.33, but its faint moving edge differed from single-frame blur by 3.61 RMS levels. The release filter held this to 1.39. The high-contrast edge differed by 0.35 RMS levels and at most two levels. These scores measure deviation from the original blur. They do not measure people or segmentation. The [full results](measurements/noise20.jsonl) include both APIs, alternate thresholds, a dim patch and foreground controls. A hard cut, explicit reset and half-second pause each had a separate stale-color check.

## Can the camera itself look less noisy?

A spatial filter averages nearby colors. [Tomasi and Manduchi](https://users.cs.duke.edu/~tomasi/papers/tomasi/tomasiIccv98.pdf) describe using color similarity to keep sharp boundaries. Averaging over time can retain texture, but movement calls for more care. [Ehmann and colleagues](https://chiakailiang.org/papers/ehmann_2018_rtv.pdf) discuss real-time video denoising on mobile hardware. [Yang and colleagues](https://www.leiy.cc/publications/TAA/TemporalAA.pdf) describe the tradeoff between accumulating samples and rejecting stale history. We tested simpler variations suitable for this compositor.

The synthetic 1080p foreground test used the camera colors already stored next to the mask as a guide, then tried four local camera samples. At half strength the guide reduced flat-patch error from 7.40 to 5.44 but retained only 81% of the fine test pattern. The local filter reached 4.86 while retaining 69%. A color-focused correction cut red-minus-green noise from 4.11 to 1.89 while retaining 92% of the pattern. All five WebGPU trials took 3.39 to 3.52 ms including Low blur versus 3.50 ms with no foreground filter. The apparent differences are small relative to timing variation. This test uses an artificial mask at 448 × 256.

We also ran a [paired offline test](grain20.py) on all 14 [webcam clips](webcam.md). The test takes 24 consecutive 256 × 256 center crops starting at three seconds. Four frames warm up the history. It adds common brightness noise, independent color noise and correlated four-pixel blocks to the source. The original compressed clip is the reference and still contains its own noise. Values below pool squared RGB differences by pixel count before taking the square root. Motion and detail sets can overlap.

| Filter on noisy video | All | Moving | Fine detail | Stable |
| --- | ---: | ---: | ---: | ---: |
| Unchanged | 7.05 | 7.04 | 6.93 | 7.05 |
| Spatial | 4.77 | 5.53 | 7.76 | 4.71 |
| Temporal with change rejection | 4.77 | 7.13 | 5.79 | 4.27 |
| Spatial and temporal | 3.62 | 5.70 | 6.81 | 3.06 |
| Temporal without change rejection | 7.18 | 31.44 | 19.37 | 4.20 |

The combined filter nearly halved injected noise but also changed fine detail by 5.53 levels on unmodified clips. This would risk smoothing eyes and hair even in good light. [Per-clip results](measurements/grain20.csv) include both noise conditions. The temporal tests here measure accuracy offline. They do not time a production GPU implementation. **Foreground filtering remains a prototype.** The most promising next step is a color-only filter on a large outgoing picture, triggered by a sustained noise estimate and checked on actual dim-camera recordings. Small pictures already gain smoothing from resizing.

## Testing cheaper XL kernels

[Eight shader variants](kernels20.mjs) ran against the [previous build](STUDY19.md) using the same four recorded 1080p frames, Low blur and two grid sizes. Each pair alternates the order of six-frame synchronized batches after two warmup pairs. Times include inference and composition. The [raw results](measurements/kernels20.jsonl) include each pair, mismatches and timing samples. Compare each candidate only with its paired control. GPU speed varied over the run.

| Change | 1024 control → trial ms | Wins / 10 | 1280 control → trial ms | Wins / 10 |
| --- | ---: | ---: | ---: | ---: |
| Single-channel opacity | 19.23 → 20.07 | 6 | 19.86 → 20.41 | 5 |
| Four horizontal lanes | 18.23 → 18.88 | 2 | 18.76 → 19.19 | 3 |
| One horizontal lane | 16.42 → 16.57 | 5 | 20.16 → 20.95 | 5 |
| Taller tiles | 18.34 → 19.86 | 3 | 21.15 → 21.02 | 6 |
| Paired intermediate | 14.42 → 15.07 | 3 | 20.91 → 21.92 | 2 |
| Single channel and taller tiles | 17.51 → 18.18 | 5 | 18.50 → 18.98 | 3 |
| Single channel and four lanes | 16.73 → 16.41 | 5 | 23.50 → 22.11 | 8 |
| Half-precision interpolation | 14.78 → 15.08 | 3 | 25.07 → 22.97 | 5 |

Seven variants exactly matched opacity and final color on the four frames. Half-precision interpolation changed 33,065 and 40,976 mask values respectively. Reducing opacity storage from four half values to one saves 3.75 MiB and 5.625 MiB on the smaller and larger grid respectively. The release combines the smaller output with wider writes. It keeps the existing interpolation precision. Requested GPU graph storage fell from 26,720,528 to 22,788,368 bytes at 1024, and from 36,268,272 to 30,370,032 bytes at 1280. These totals exclude the compositor, textures, browser and driver overhead.

The [integration check](parity19.mjs) compared the production graph with the independent four-channel prototype using the same compositor. All 64 frame pairs matched exactly for opacity and final RGB, across both grids, portrait and landscape, three blur strengths and replacement. This verifies the sampled inputs only.

## Gentle framing and visible pixels

The [framing study](framing20.md) includes detector timings, a crop controller, its [interactive demo](https://pseudosavant.github.io/ps-web-tools/meet/benchmarks/hd/framing20.html) and a [visible-area estimate](framing20.md#can-we-skip-hidden-pixels). A viewer can gently adjust a square crop using the midpoint of the eyes. The prototype waits for 1.2 seconds of displacement, ignores a 0.8-second lean and limits travel to 6% of frame width per second. Average horizontal offset on recorded solo clips fell from 9.92% to 5.21% of tile width. The detector and its runtime are separate from Room to Meet. No face tracking runs in calls.

A sender knows general video preferences and receives a compact-camera hint. The viewer's exact crop is local. If every viewer used the same centered square, about 44% of a 16∶9 frame would be hidden. Example margins for movement and filtering lower that to 25%. A single full-frame viewer removes the opportunity. These are pixel fractions. They do not translate directly into time saved. Keep the full view protected at all times. Try reducing the resolution when everyone requests thumbnails before exchanging crop hints.

## Reproduction

Use the [fixture setup](STUDY18.md#reproducing-the-results) and [local playback setup](receiver19.md#local-run). Work from the meet directory with a fresh LAB outside the site. Set HD, TEST_CAMERA, PLAYWRIGHT_PATH and CHROME_PATH. The pinned network and noise tests use Git commit f3abffed20c513c570af28539133ef1f08070de4. The noise comparison needs no camera clip. The kernel timing also needs the first four images for clip 111. The offline camera test uses FFmpeg, NumPy and the 14 videos in the private round15 data directory. Use the individual motion and framing studies for their procedures.

~~~powershell
node benchmarks/hd/noise20.mjs
node benchmarks/hd/kernels20.mjs
python -B benchmarks/hd/grain20.py
$env:RECEIVER19='adaptive'
$env:HEIGHT19='1080'
$env:BLUR19='low'
$env:WINDOWS19='3'
$env:WINDOW19_MS='10000'
$env:REVERSE19='0'
node benchmarks/hd/play20.mjs packed | Out-File "$env:LAB/packA.json" -Encoding utf8
$env:REVERSE19='1'
node benchmarks/hd/play20.mjs packed | Out-File "$env:LAB/packB.json" -Encoding utf8
python -B benchmarks/hd/results19.py packA packB
~~~

Run one GPU test at a time. The packed option is the shipping XL path. The reference option uses the earlier output layout for comparison. For other playback rows set RECEIVER19 to the source column, pass the variant column to play20.mjs and use the height, blur and reverse columns. Short runs use one window per block. Preserve each trace under its own name and pass those names to results19.py. Only the numerical summaries are published.
