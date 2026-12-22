# WebGPU XL in Room to Meet beta 19

December 22, 2026 · Edge 159.0.4402.55 · Ryzen 5 5500U with integrated Radeon graphics

**XL · WebGPU is an opt-in setting for background blur and replacement.** Choose it under Settings, Camera, Edge detail. The default output ceiling is still 720p on desktop. Select **Allow 1080p with effects** to raise it. The existing WebGL 2 XL setting and the renderer comparison preference remain independent.

## What changed

The new path uses the existing XL weights and verifies the same file digest. WebGPU needs half precision, packed integer dot products and a browser with Float16Array. On supported computers a lighter effect starts first. A second worker loads XL, compiles it and renders a blank test frame privately. The outgoing track stays on the current effect until the replacement is ready. Its history resets before the first camera frame. Settings reports the active detail separately from the requested setting.

A 720p source can use a 1024 × 640 mask. With 1080p enabled, a large enough camera can move up to 1280 × 768 after sustained spare time at the smaller size. The worker swaps axes for portrait video. Each grid has a specialized decoder. The graph uses packed byte arithmetic for much of the network and keeps half precision where needed. Four temporary buffers are shared across nonoverlapping operations. On the full grid, the graph allocation count fell from 311 to 220 and requested bytes from 47,054,592 to 36,268,272 compared with the prototype. These are graph allocations, excluding the compositor, frame textures, browser and driver overhead.

During testing, building a new graph could cost enough time to trigger a 720p fallback just as the 1080p worker became ready. The WebGPU XL path now restarts delivery measurements during compilation and rotation. Encoder pressure and existing retry delays still apply. A failed downgrade from full XL to the smaller XL grid can fall through to Small. A model outage keeps the active protected worker running. If every effect fails, the camera turns off.

## Image checks

[Browser comparison](parity19.mjs) matched the tested [prototype](STUDY18.md) exactly on the laptop. There were zero differing mask samples and zero differing RGB bytes across 64 frame pairs. These were four frames of one clip at two mask sizes, in both orientations, with Very Low, Low and Very High blur, plus replacement. The test fixes the history clock at 30 fps. Both graphs use the same beta 19 compositor. This checks the network integration for these inputs only.

We also repeated the packed XL reference and tested three new correction models against labels. The [motion results](measurements/motion19.csv) use the same held-out 11 clips and separate two-person stress clip as beta 18. Each has 48 frames. This is 19.2 seconds of material in total. The full-grid packed reference reproduced the earlier scores. The [WebGL XL comparison](measurements/video18.csv) is the earlier blindGL18 and hardGL18 controls. These scores describe the 1280 × 768 grid at 1080p. They do not describe a call after a step down to a smaller mask.

| Model | Whole image | Moving edges | Entry | Trails | Flicker | Two-person trails |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WebGL XL | 2.479 | 23.21 | 16.01 | 20.83 | 1.423 | 13.38 |
| Packed XL | 2.447 | 22.97 | 15.66 | 20.70 | 1.432 | 13.40 |
| Previous correction | 2.459 | 21.74 | 14.05 | 21.27 | 1.458 | 18.42 |
| Cover19 | 2.455 | 21.43 | 13.96 | 20.44 | 1.466 | 16.97 |
| Clear19 | 2.453 | 21.35 | 14.11 | 20.14 | 1.472 | 16.38 |
| Mix19 | 2.458 | 21.73 | 13.99 | 21.12 | 1.445 | 18.03 |

Lower is better, in opacity points out of 100. The first five columns use the 11 clips. Moving edges use pooled pixels where labeled opacity changed by at least 64 of 255 near the boundary. Entry measures lost foreground. Trails measure excess opacity after movement. Flicker measures changes in error on stable edges. See the [scoring code](score.js).

**No newly trained weights ship.** The [11 training runs](temporal19.md) improved several motion scores. Clear19 reduced pooled moving-edge error by 7.1% versus packed XL but left 22.2% more trail error in the two-person scene. It also increased flicker. These data have restrictions on commercial use. The next experiment should use separate foreground labels for people crossing each other, longer clips and training data with redistribution rights.

## Smoother light blur

![Two magnified slanted edges before and after the Very Low and Low changes](measurements/edges19.png)

The old 720p effect blurred a 320 × 180 image. At Very Low the Gaussian spread was only 0.6 of a pixel on this grid. The old sampler also averaged neighboring camera values before converting their colors to linear light. On a black and white diagonal, a nominal half-bright sample could contribute only about 21% of the light. The weight varied with the line's position on the grid.

Both light levels now average the colors in linear light. WebGPU can sample the same texture through an sRGB view. WebGL uses a polynomial approximation for the conversion. Very Low doubles the background grid to 640 × 360 at 720p, then adjusts the Gaussian to preserve the effective blur width. Low keeps the less expensive quarter-size grid. Only strength or size changes recalculate filter weights. The added per-pixel work stays on the GPU.

The [test chart](blur19.mjs) has three slopes and a synthetic foreground. The table reports the RMS deviation of the 50% luminance crossing from a full-resolution Gaussian after removing the mean shift for each slope. This measures spatial stair-stepping in pixels. It does not measure flicker. Width measures the distance between 10% and 90% luminance. Timing covers image upload, fixed mask history, filtering, composition, bitmap handoff and synchronization. It excludes segmentation, readback and WebRTC. The medians are from ten batches of eight frames per version after warmup, alternating the order. These are wall times per frame, with no isolated CPU or energy measurement.

| Renderer | Output | Strength | Edge deviation before / after, px | Width before / after, px | Median before / after, ms |
| --- | --- | --- | ---: | ---: | ---: |
| WebGPU | 720p | Very Low | 0.159 / 0.018 | 7.95 / 8.05 | 3.16 / 4.01 |
| WebGPU | 720p | Low | 0.096 / 0.046 | 13.36 / 13.41 | 3.19 / 3.14 |
| WebGL 2 | 720p | Very Low | 0.159 / 0.017 | 7.95 / 8.05 | 5.79 / 7.23 |
| WebGL 2 | 720p | Low | 0.096 / 0.046 | 13.36 / 13.41 | 6.26 / 5.83 |
| WebGPU | 1080p | Very Low | 0.119 / 0.018 | 10.04 / 10.01 | 5.36 / 6.58 |
| WebGPU | 1080p | Low | 0.082 / 0.034 | 17.75 / 17.77 | 5.63 / 5.46 |
| WebGL 2 | 1080p | Very Low | 0.119 / 0.018 | 10.04 / 10.01 | 9.74 / 11.19 |
| WebGL 2 | 1080p | Low | 0.082 / 0.034 | 17.75 / 17.77 | 10.81 / 11.25 |

The [measurements](measurements/blur19.jsonl) include all batches, p90 values and grayscale errors. Medium, High and Very High matched beta 18 byte for byte on both renderers at both resolutions. The separate WebGL test of a 1080p camera feeding a 720p output reduced deviation from 0.240 to 0.037 px at Very Low and from 0.195 to 0.058 px at Low.

We also measured [other filters](blurFine19.mjs). A denser grid without correcting color reduced 720p Low deviation only from 0.096 to 0.088 px. Extending the Gaussian alone changed little. Correcting color and using the finer grid for both levels brought 720p Low to 0.019 px. It needed four times as many intermediate pixels for the default setting. On this laptop the less expensive version removed over half the error at Low while limiting the larger buffers to Very Low. Small changes in processing time vary between trials.

## Receiver playback

[Receiver diagnostic](receiver19.md) runs two isolated browser contexts on this laptop. The sender plays the same ten-second 1080p30 recording through fake capture, keeps a 480-pixel preview and sends VP8 over WebRTC. The receiver changes the size of one video element without renegotiating the stream. Each block warms for two seconds. The first order is full, compact, compact, full. The second reverses it. Full means 1920 × 1080 CSS pixels and compact means 480 × 270. The camera track and decoded resolution are measured separately from the size of the video element.

Displayed fps uses the browser's total video frames minus drops over elapsed time. The [windows](measurements/windows19.csv) include received, decoded and presented rates, observed dimensions for each window, playback drops, callback gaps of at least 100 ms, and p95 receive-to-expected-display times. A skipped callback can also mean the JavaScript thread was busy. See the [per-run summaries](measurements/playback19.csv) for mask and preview transitions. The observed column uses both RTP samples and all callback dimensions in each window. Different sizes in one window are marked mixed. Short changes between observations can escape detection. Each timeline records milliseconds from measurement start followed by the mask's longer dimension or the preview size. Zero mask width denotes the raw control.

The browser runs headless. This measures browser playback on a single shared CPU and GPU. It cannot isolate physical monitor scanout, Internet conditions, full meeting UI load, other devices or sender feedback from multiple participants.

### Why start with a smaller XL mask?

These controls preceded the new light blur and the final adaptation rules. The two rate columns give displayed fps with the two presentation orders. The duration excludes warmup.

| Earlier build or control | First | Reverse | Seconds per run | Runs |
| --- | ---: | ---: | ---: | --- |
| Raw 1080p | 29.75 | 28.14 | 48 | controlA/B |
| Start immediately at full XL | 26.49 | 25.53 | 120 | liveA/B |
| Lock full XL and 1080p | 22.89 | 22.10 | 120 | fixedA/B |
| Earlier full XL prototype, locked | 21.15 | 20.15 | 32 | refA/B |
| Lock 1024 × 640 XL and 1080p | 25.37 | 27.85 | 32 | miniA/B |

Even the raw camera decoded 29.97 fps in both trials while losing 13 and 88 frames in playback. Forcing full XL reduced throughput before the receiver and lost additional frames after decode. Both early adaptive runs kept the output at 1080p but dropped out of XL within 16 seconds. The smaller XL grid improved playback in both short tests. These runs used the same laptop for both ends. Changing the size of the receiving element did not consistently fix playback.

We could not reproduce the [earlier full XL result](STUDY18.md) of 29.11 and 29.44 displayed fps in this session. Different harnesses, run lengths and system load limit comparisons between sessions. The prototype also slowed down in the new receiver test. The measurements do not establish a single cause.

Beta 19 starts XL at 1024 × 640. It requires sustained delivery and spare GPU time before trying the larger grid. When overloaded at 1080p, the camera can try 720p before giving up the 1024 × 640 mask. This preserves more edge detail when the output has to shrink.

The tables also include brief development checks. The defaultA and defaultB runs requested 720p with Low, strong720 and strongA used Very High, and startup19 tested an intermediate startup policy at 1080p. The last of these lost XL in about five seconds. These intermediate runs document earlier choices. Only the six rows below describe the final code.

### Final beta 19 playback

All six runs requested XL · WebGPU. They began with a 448 × 256 mask. The HD column counts ten-second windows with 1920 × 1080 observed throughout. Displayed fps averages the entire run, including any changes of mask or output. Gaps count frame callbacks at least 100 ms apart.

| Run | Output ceiling | Blur | Seconds | HD windows | Decoded fps | Displayed fps | Playback drops | Gaps |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| release720A | 720p | Low | 80 | 0/8 | 29.66 | 29.12 | 43 | 2 |
| release720B | 720p | Low | 80 | 0/8 | 29.08 | 28.32 | 60 | 14 |
| light720 | 720p | Very Low | 40 | 0/4 | 29.32 | 28.07 | 51 | 3 |
| releaseHD1 | 1080p | Low | 120 | 6/12 | 28.43 | 26.84 | 189 | 55 |
| releaseHD2 | 1080p | Low | 120 | 5/12 | 27.88 | 26.27 | 193 | 73 |
| maxHD | 1080p | Very High | 40 | 0/4 | 27.42 | 26.27 | 48 | 28 |

**720p remains the best starting point on this computer.** The first Low run and the Very Low run kept the 1024 × 640 XL mask after startup. In the reverse Low trial the receiver fell to 23.4 displayed fps during a ten-second window. The mask fell to 512 × 288 around 30 seconds in. Each remaining window displayed at least 28.89 fps. The Low trials averaged 28.72 displayed fps together, including that fallback. The shorter Very Low run is a spot check. Use the paired filter timings above to compare the cost of blur strengths.

Both longer Low trials with 1080p allowed held the 1024 × 640 mask after startup. Neither reached the larger 1280 × 768 mask. The first run had six windows entirely at 1080p averaging 27.71 displayed fps, two at 720p averaging 26.69 and four mixed averaging 25.62. The reverse run had five entirely at 1080p averaging 26.25, two at 720p averaging 28.54 and five mixed averaging 25.37. These groups are selected by the controller's response to load. Comparing their averages cannot establish the cost of a resolution switch. The Very High run included two mixed windows and two at 720p.

The [target](STUDY18.md) of at least 29.5 displayed fps in both two-minute runs at sustained 1920 × 1080 with XL remains open. A separate receiver would help isolate how much the local decoder and playback compete with effects and encoding. Until then, leave XL optional and compare actual playback, mask size and output dimensions together.

## Reproducing the checks

Start in `meet` with the [private fixture setup](STUDY18.md#reproducing-the-results) and [browser setup](receiver19.md#local-run). Keep recordings and test traces outside the site. The chart only needs the browser setup, the beta 18 Git object and a writable lab directory. The parity test also needs the beta 17 Git object and the first four holdout images of clip 111. Use the [training instructions](temporal19.md#reproduction) for the motion comparison.

~~~powershell
$env:LAB = "$env:HD/round19"
New-Item -ItemType Directory -Force -Path $env:LAB
$env:TEST_CAMERA = "$env:HD/round18/meeting.y4m"
node benchmarks/hd/blur19.mjs --chart
node benchmarks/hd/blur19.mjs --scaled
node benchmarks/hd/parity19.mjs
$env:RECEIVER19 = 'adaptive'
$env:BLUR19 = 'low'
$env:HEIGHT19 = '720'
$env:WINDOWS19 = '2'
$env:WINDOW19_MS = '10000'
$env:REVERSE19 = '0'
node benchmarks/hd/receiver19.mjs | Set-Content -Encoding utf8 "$env:LAB/first.json"
$env:REVERSE19 = '1'
node benchmarks/hd/receiver19.mjs | Set-Content -Encoding utf8 "$env:LAB/second.json"
python -B benchmarks/hd/results19.py first second
~~~

Set `HEIGHT19` to 1080 and `WINDOWS19` to 3 for the longer pair. Use one window per block for the strength checks. Keep runs serial. Use distinct filenames for each trial. The [exporter](results19.py) validates timing, dimensions, visibility, order and counters before writing the two tables in the lab's `measured` directory.
