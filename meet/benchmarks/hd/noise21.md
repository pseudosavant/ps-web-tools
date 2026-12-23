# Camera grain at 720p and 1080p

December 22, 2026 · Edge 159.0.4402.55 · Ryzen 5 5500U with integrated Radeon graphics

[Compare filters on the same moving picture](noise21.html). Select **No grain** for a clean control. Choose **Dim** for a harder case. The two views use the same generated source. No camera access, model or network connection is needed after loading the demo.

**At 1080p the directional filter removed 31% of simulated RGB error and 43% of chroma error.** Clean controls stayed identical. Faint stripes lost some contrast when grain was present. Whole-call frame rates changed little. An opt-in control for HD video with background effects is a reasonable first step.

## What changed

The [previous tests](STUDY20.md) flagged a loss of detail in clean light. The new filter first checks if there is enough grain to intervene. It runs in the last WebGL 2 or WebGPU pass. It has no history and uses no new textures, readback, render pass or downloaded model. The [interactive comparison](noise21-demo.js) uses the same directional WebGL 2 shader as the browser tests. The comparison reads pixels to score the demo only.

1. Below a 720-pixel short edge, keep the existing picture.
2. Measure 96 locations in the interior of the current picture. Four RGB samples two pixels apart give a diagonal difference. Simple horizontal and vertical changes cancel. Large edges get less weight. Each vertex of the full-screen triangle evaluates the same score and passes it to the fragment shader.
3. At zero confidence, skip the four extra bilinear lookups. Otherwise, check the horizontal and vertical neighborhoods of each fully opaque foreground pixel. Favor the quieter direction. Protect strong color changes. Keep more luminance detail where both directions vary.
4. Leave segmentation, fractional opacity and background treatment alone. The new filter reads the current camera frame only. It cannot introduce a delayed copy of an earlier frame. Flicker, spatial softness, codec artifacts and errors from the existing matte or blur can still occur.

### Why directional filtering

The [offline sweep](measurements/grain21.csv) includes older temporal controls, guided approaches, local kernels and several directional variants. In the first eight clips, a full previous-frame control gave 5.37 RGB error under simulated sensor noise and 6.30 frame-to-frame residual. Its fine contrast bias was −8.34% against −0.22% in the noisy input. It also needed an extra full camera image. Reusing a prior color guide alone lost even more contrast.

We tested a filter driven by spatial derivatives of the current segmentation color guide. Its sensor-noise RGB error was 5.53 on the full 1080p set at a 1024 × 640 mask. That looked good in aggregate. A [moving test chart](measurements/grain21-detail.csv) exposed the cost on faint details.

| 1080p chart with sensor noise | Fine contrast | Mid contrast | Color contrast | Flat RGB error |
| --- | ---: | ---: | ---: | ---: |
| Input | 99.6% | 100.3% | 99.7% | 7.99 |
| Current color guide | 63.5% | 92.2% | 58.6% | 5.01 |
| Stronger directional | 71.1% | 89.0% | 68.6% | 4.65 |
| Guarded directional | 82.0% | 92.1% | 70.2% | 5.17 |

The chart uses a 0.9-pixel horizontal shift each frame. Fine and mid luma waves have an amplitude of 10 levels and periods of about 3 and 10 pixels. The tinted stripe period is 5.7 pixels. Contrast is the signed projection onto the target signal, in percent. Sensor noise can inflate this estimate above 100%. The directional filter still softens subtle detail in noisy frames. A clean, highly textured scene could also fool a sparse detector.

### Paired replay

The [14 recorded webcam clips](webcam.md) served as references. No one’s live camera was used. We decoded 24 frames from three seconds in each clip and added seeded noise. Each trial sampled 60 × 60 locations inside a 256 × 256 center crop. The first four frames warm up temporal controls. Each error pools 1,008,000 scored RGB locations. The original clips already contain compression and noise. The units are RMS differences on a 0 to 255 scale, relative to those references. Lower is better.

| Output and test | RGB error | Moving error | Chroma error | Stable jitter |
| --- | ---: | ---: | ---: | ---: |
| 1080p sensor | 8.00 → 5.54 | 8.03 → 6.45 | 5.19 → 2.96 | 11.30 → 7.64 |
| 720p sensor | 7.99 → 5.61 | 8.01 → 6.36 | 5.18 → 2.97 | 11.27 → 7.73 |
| 1080p dim | 12.45 → 10.54 | 12.56 → 11.12 | 7.53 → 4.74 | 17.59 → 14.85 |
| 720p dim | 12.51 → 10.63 | 12.91 → 11.46 | 7.53 → 4.75 | 17.67 → 14.99 |
| 1080p prefiltered | 5.38 → 5.24 | 5.38 → 5.25 | 3.55 → 3.43 | 7.60 → 7.41 |

- Sensor noise combines common noise of standard deviation 5.5, independent RGB noise of 5.5 on 2 × 2 blocks and a common term of 2 on 4 × 4 blocks. The dim test reduces light, adds intensity-dependent noise and increases color and block noise. Prefiltering attenuates noise with a separable 1, 2, 1 kernel. A weak-noise control had little room for improvement and the filter largely stayed off.
- Chroma error removes the luma component first. Motion requires a change of at least 24 in a reference channel. Jitter measures frame-to-frame changes in residual error where reference channels change by at most three. Fine detail requires at least eight levels of difference from a 3 × 3 binomial average. Signed fine contrast bias projects luma error onto that detail. It went from −1.84% to −3.94% at 1080p for sensor noise. The motion column in the CSV labeled `lagPct` is a signed projection onto the preceding difference. Even a memoryless filter can score nonzero here.
- This replay estimates color treatment inside fully opaque areas. The spatial guide calculations model bilinear samples in software. The guide grid does not affect the directional filter. It estimates grain from each crop. The separate [full-frame probe](measurements/grain21-probes.csv) samples the entire image at 5 fps for 10 seconds per clip. The 96-site probe bypassed all 1,400 unmodified frames across both resolutions. It applied over 90% strength on all 1,400 simulated sensor frames and all 1,400 dim frames. Real cameras and uncompressed lighting conditions still need testing.
- The guarded directional filter is `soften` in Python and `axisGuard` in the browser. The 1.5-pixel sampling distance is fixed. The other demo options are `tightDerivative` at a 640 × 384 guide and `axis1.5strong`. The chart above uses a 1024 × 640 guide. The demo instead shows a 720p illustration with an 8-bit guide, isolated from the segmentation model.

## Browser checks

The playback tests use two isolated endpoints in Edge 159 on the same Windows laptop. The video comes from the local fixture. Neither endpoint joins a meeting, uses an external relay or opens a physical camera. Keep three measurements separate.

- The [fixed-mask benchmark](noise21.mjs) covers input, a synthetic matte with 65% opaque foreground, a 7% fractional strip and background, Low blur and the final compositor. It excludes neural inference and encoding. Frame readback for quality checks happens outside the timed batches. The synthetic chart uses the same generated grain across alternatives. Each score discards two warm-up frames.
- The [XL test](noise21.mjs) includes real packed inference at a 1024 × 640 grid. Four frames from each recording are cycled. The noisy condition overlays a gray tile with changing color and brightness grain. The clean condition passes the original frames through. Whole-frame comparisons reset history and count pixels with a changed RGB channel. They do not assume the model covers the whole reference person.
- The [local playback test](noise21-play.mjs) includes a 480-pixel preview, VP8 encoding, the local peer connection, decoding and actual video playback. It covers both 480-pixel and 1920-pixel-wide receiver views. The noisy loop adds FFmpeg noise to the source before the sender resizes it. A separate software probe on 50 frames of each size gave zero strength for the original sample, 100% mean strength on noisy 1080p and 73% at 720p. These are replay estimates. The shader sends no detector telemetry.

The same test caught a replacement-specific error. Comparing a weighted alpha to exactly one in WebGPU skipped about 30% of the expected changes in a uniformly opaque portrait chart. Weighted division can round just below one. The corrected path checks that all four neighboring mask entries are saturated, as the blur path does. With the patch test, each API changed 678,137 sampled RGB channels at both sizes. The test now checks adequate coverage as well as zero changes outside opaque pixels.

[The fixed-mask results](measurements/noise21-gpu.csv) include both APIs, smaller input, portrait replacement and alternative kernels. On the 24-frame noisy chart the selected filter gave the same result for both APIs. Flat RGB error was 7.78 → 4.76. Frame-to-frame variation in the flat patch was 10.99 → 6.73. Contrast in the patterned patch was 1.010 → 0.855. The clean control, 540p input, fractional strip and background checks showed no changes.

The [XL tests](measurements/noise21-xl.csv) use scenes 111 and 112. Less of the camera picture is occupied by a person in the first scene. The detector left both unmodified recordings unchanged at 720p and 1080p. With synthetic noise at 1080p, 7.2% and 50.6% of all pixels changed across the four frames in the respective scenes. Those percentages measure how much of the frame received color correction.

### Timing method

Each GPU test alternates order, warms up two batches and runs the full batch before synchronization. Times include the cost of producing and closing output bitmaps. The paired cost is the median of within-batch differences, independent of the medians for each condition. A negative estimate can reflect run variation. CPU figures use the change in total process CPU time reported by the isolated browser across the timed batch, divided by frame count. They can exceed wall time on a multicore processor. They do not measure power draw or battery life.

[Cost measurements](measurements/noise21-cost.csv) use eight 80-frame batches per treatment for the fixed mask. The packed XL run uses two repetitions of eight 24-frame batches per treatment, with scene 112. Each cell below reports milliseconds per frame.

| Path and grid | Paired cost, clean | Paired cost, noisy | CPU time, noisy |
| --- | ---: | ---: | ---: |
| WebGL 2 fixed, 720p at 640 | +0.04 | +0.09 | 0.64 → 0.70 |
| WebGPU fixed, 720p at 640 | +0.12 | +0.05 | 2.90 → 2.94 |
| WebGL 2 fixed, 1080p at 512 | +0.04 | +0.26 | 0.75 → 0.82 |
| WebGPU fixed, 1080p at 512 | +0.02 | +0.19 | 3.49 → 3.81 |
| WebGPU XL, 720p at 1024 | −0.10 | +0.05 | 6.48 → 6.09 |
| WebGPU XL, 1080p at 1024 | +0.21 | +0.51 | 6.05 → 6.17 |

The separate profile sweep and XL coverage tests used twelve eight-frame batches. At 1080p on the larger foreground the noisy XL run cost +0.79 ms paired. The two longer-batch repetitions cost +0.74 and +0.20 ms. Clean XL results varied more, from −0.23 to +1.40 ms. These variations are large relative to the correction. The chart timings are more stable.

### Whole calls

The [independent call runs](measurements/noise21-calls.csv) on the noisy loop varied enough to obscure small changes. Two stock 1080p runs averaged 25.0 and 25.0 displayed fps, while the corresponding filtered runs averaged 20.7 and 26.0. The independent 720p comparison requested adaptive XL. We retained these runs and added a [within-call switch](noise21-switch.mjs) to avoid repeatedly restarting the model and peer.

The [paired windows](measurements/noise21-paired.csv) use four calls per resolution and condition. The 720p path uses automatic detail. The 1080p path pins XL at a 1024 × 640 grid. The test precompiles both final pipelines. A local control message selects one at a time. The worker acknowledges that choice on the next draw. Each block waits two seconds, then measures 3.2 seconds. We balance the initial choice and the order of the small and large viewer tiles. Every row below averages eight windows per treatment, including the first interval while automatic detail adjusts. Numbers before and after the arrow correspond to the existing and filtered pipelines.

| Input | Displayed fps | Decoded fps | Encode ms | VP8 quantizer | kb/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 720p original | 27.37 → 27.40 | 27.91 → 28.41 | 11.38 → 11.33 | 10.86 → 10.47 | 3348 → 3404 |
| 720p noisy | 27.36 → 27.33 | 27.75 → 27.75 | 11.31 → 11.27 | 24.79 → 18.52 | 3278 → 3331 |
| 1080p original | 24.75 → 25.18 | 26.54 → 26.54 | 16.71 → 16.27 | 25.58 → 26.91 | 3491 → 3303 |
| 1080p noisy | 23.70 → 24.04 | 26.00 → 25.71 | 17.88 → 17.50 | 53.67 → 44.47 | 3384 → 3556 |

There is no clear effect on frame rate. Differences between treatments in single calls ranged from −4.53 to +7.34 displayed fps across these groups. After the first block, noisy 720p averaged 28.94 → 29.15 displayed fps and 1080p averaged 24.00 → 24.15. The lower average VP8 quantizer on noisy input is encouraging, though the encoder used slightly more bandwidth. It does not establish a decoded-picture quality gain. Both peers share this one laptop. Encoding, decoding, GPU work and the display can contend. These tests do not establish 1080p30 delivery or lower battery draw.

My recommendation is an optional setting for cameras with background effects already enabled. Leave it off initially. Skip the correction at smaller sizes and keep the existing unfiltered shader when disabled. Retain existing protected background behavior if the additional shader fails. The main remaining check is real dim-light camera footage, including hair, fabric, motion and clean textured rooms on mobile hardware.

## Reproduction

Run from `meet` in PowerShell 7 with Python, NumPy, FFmpeg, Node, Playwright and a recent hardware-accelerated browser. Set `HD` to the private fixture directory used by the [webcam replay](webcam.md). The directory needs `round15/data/1.mp4` through `14.mp4`. The optional XL test reads `round18/holdout/v111-00.png` through `v111-03.png` and their `v112` counterparts. The browser harness intercepts local requests and serves the pinned `b671fbf` meeting modules from Git. The current checkout supplies the model files. All commands return numbers only unless the demo screenshot directory `LAB` is set. Set `LAB` to an existing private output directory outside the site for replay files.

```powershell
$env:OMP_NUM_THREADS = '1'
$env:OPENBLAS_NUM_THREADS = '1'
$env:MKL_NUM_THREADS = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
if (-not $env:LAB -or -not (Test-Path -LiteralPath $env:LAB -PathType Container)) {
  throw 'Set LAB to a private output directory'
}
$out = $env:LAB
python benchmarks/hd/grain21.py --split train > "$out/initial.csv"
python benchmarks/hd/grain21-score.py "$out/initial.csv" > "$out/train-summary.csv"
foreach ($height in 1080,720) {
  $second = if ($height -eq 1080) {448} else {640}
  python benchmarks/hd/grain21.py --pass2 --count 96 --split all --height $height --grids 1024 $second > "$out/eval$height.csv"
  python benchmarks/hd/grain21-score.py "$out/eval$height.csv" > "$out/eval$height-summary.csv"
  python benchmarks/hd/grain21.py --axis --count 96 --split all --height $height > "$out/final$height.csv"
  python benchmarks/hd/grain21-score.py "$out/final$height.csv" > "$out/final$height-summary.csv"
  python benchmarks/hd/grain21-probe.py --height $height > "$out/full$height.csv"
}
python benchmarks/hd/grain21-detail.py > "$out/detail.csv"
python benchmarks/hd/noise21-score.py sweep "$out/train-summary.csv" "$out/eval1080-summary.csv" "$out/eval720-summary.csv" "$out/final1080-summary.csv" "$out/final720-summary.csv"
python benchmarks/hd/noise21-score.py probe "$out/full720.csv" "$out/full1080.csv"
```

Set `CHROME_PATH` to the Edge executable and `PLAYWRIGHT_PATH` to the installed Playwright package if needed. The demo test optionally writes local screenshots to `LAB`. Keep the output separate from production assets.

```powershell
npm test -- benchmarks/hd/noise21.test.mjs
node benchmarks/hd/noise21-ui.mjs
node benchmarks/hd/noise21.mjs > "$out/gpu.jsonl"
$env:PROFILES21 = 'stock,axisGuard'
node benchmarks/hd/noise21.mjs --cpu > "$out/cpu.jsonl"
node benchmarks/hd/noise21.mjs --xl > "$out/xl.jsonl"
node benchmarks/hd/noise21.mjs --replace --portrait --quality > "$out/replace.jsonl"
$env:HEIGHT21 = '540'
node benchmarks/hd/noise21.mjs --quality --smoke > "$out/small.jsonl"
$env:HEIGHT21 = $null
$env:SCENE21 = '112'
node benchmarks/hd/noise21.mjs --xl > "$out/xl112.jsonl"
$env:BATCH21 = '24'
node benchmarks/hd/noise21.mjs --xl --cpu > "$out/xlCPU.jsonl"
node benchmarks/hd/noise21.mjs --xl --cpu > "$out/xlRepeat.jsonl"
$env:BATCH21 = $null
$env:SCENE21 = $null
foreach ($height in 720,1080) {
  $env:HEIGHT21 = "$height"
  $env:GRID21 = if ($height -eq 720) {'640'} else {'512'}
  node benchmarks/hd/noise21.mjs --cpu > "$out/cpu$height.jsonl"
}
$env:HEIGHT21 = $null
$env:GRID21 = $null
python benchmarks/hd/noise21-score.py gpu "$out/gpu.jsonl" "$out/replace.jsonl" "$out/small.jsonl"
python benchmarks/hd/noise21-score.py gpu "$out/xl.jsonl" "$out/xl112.jsonl"
python benchmarks/hd/noise21-score.py gpu "$out/cpu.jsonl" "$out/cpu720.jsonl" "$out/cpu1080.jsonl" "$out/xlCPU.jsonl" "$out/xlRepeat.jsonl"
```

Use the existing [local loopback](receiver19.mjs) fixture. The input must be a 1920 × 1080, 30 fps Y4M recording. The example tests noisy 1080p. Repeat using the original loop and using `adaptive` with `HEIGHT19=720`. Set `REVERSE19=1` and swap the order on the second pass. Use `noise-` or `clean-` as the result prefix for the playback summarizer.

```powershell
$inputLoop = "$env:HD/round18/meeting.y4m"
ffmpeg -nostdin -v error -threads 1 -i $inputLoop -filter_threads 1 -vf 'noise=alls=20:allf=t+u:all_seed=2150' -pix_fmt yuv420p -f yuv4mpegpipe "$out/noisy.y4m"
$env:TEST_CAMERA = "$out/noisy.y4m"
$env:HEIGHT19 = '1080'
$env:RECEIVER19 = 'xl1024'
$env:WINDOW19_MS = '2800'
$env:WINDOWS19 = '1'
$env:BLUR19 = 'low'
$env:REVERSE19 = '0'
foreach ($name in 'stock','axisGuard') {
  node benchmarks/hd/noise21-play.mjs $name > "$out/noise-1080-0-$name.jsonl"
  python benchmarks/hd/noise21-score.py play "$out/noise-1080-0-$name.jsonl"
}
```

For the same-call tests set `WINDOW19_MS` to 3200 and `WINDOWS19` to 1. For 720p set `RECEIVER19` to `adaptive` and `AUTO21` to 1. For 1080p set `RECEIVER19` to `xl1024` and `AUTO21` to 0. Set `TEST_CAMERA` first to the original replay, then the noisy loop. Run `noise21-play.mjs pairedAB` and `noise21-play.mjs pairedBA` first with `REVERSE19=0`, then in opposite order with `REVERSE19=1`. Save each JSON line to its own file. Pass the filenames to `python benchmarks/hd/noise21-score.py paired`.

The in-memory trial changes validate the pinned source and never overwrite the renderer. If those substitutions fail on a newer release, compare the original pinned source before updating the test. The directional correction and texture checks are independent of the live model selection.
