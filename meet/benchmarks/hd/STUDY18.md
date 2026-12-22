# How close can background blur get to XL quality at 1080p30?

**Room to Meet beta 18** · December 22, 2026 · Ryzen 5 5500U with integrated Radeon graphics

**The full packed XL prototype reached 29.11 and 29.44 displayed fps at 1920 × 1080.** Its whole-image opacity error was 2.45 against 2.48 for the WebGL XL reference on 11 unseen clips. It stayed close on moving edges, flicker and the two-person stress test. A smaller 1024 × 640 XL model reached 29.63 and 29.29 fps. The engineering target is at least 29.5 displayed fps in **both** multi-minute calls while preserving moving edges and stable foreground. Neither pair cleared it. The smaller model was less reliable on small subjects in the earlier test.

**Beta 18 ships the WebGPU Small optimizations and the WebGL HD and XL weight layout.** It keeps the same camera defaults, models, effect strengths and protections. The experimental XL WebGPU graph, newly trained weights and frame prediction stay in the lab. The results cover 270 experiment sets including 220 timed calls. Playback still depends on encoding, decoding and presentation. We have no direct comparison with Google Meet.

![Two measured playback rates for each path with whole-frame and moving-edge errors](measurements/playback18.svg)

## Sustained calls

Both columns of frame rates below are receiver playback at full 1920 × 1080 with Low blur. Each case ran for 123 seconds in each order. The last columns show individual p95 receive-to-display times and counts of callback gaps of at least 100 ms. The source, preview, encoder and receiver share one machine. Each group of comparisons reverses independently. Compare absolute rates between groups cautiously.

| Path | First fps | Reverse fps | Receive p95, ms | Gaps |
| --- | ---: | ---: | ---: | ---: |
| Raw camera control | 29.75 | 29.74 | 60 / 59 | 1 / 1 |
| WebGL Small, unchanged | 28.95 | 29.46 | 75 / 68 | 4 / 0 |
| WebGPU Small, beta 17 | 29.75 | 29.57 | 70 / 66 | 2 / 0 |
| WebGPU Small, beta 18 | 26.05 | 28.82 | 93 / 84 | 16 / 3 |
| WebGL HD, beta 17 | 26.16 | 29.25 | 132 / 71 | 61 / 3 |
| WebGL HD, beta 18 | 27.90 | 28.66 | 93 / 80 | 14 / 7 |
| WebGL XL, beta 17 | 18.68 | 17.65 | 236 / 244 | 395 / 470 |
| WebGL XL, beta 18 | 19.47 | 20.69 | 265 / 206 | 366 / 245 |
| Packed XL, full grid | 29.11 | 29.44 | 171 / 111 | 18 / 5 |
| Packed XL, 1024 × 640 | 29.63 | 29.29 | 68 / 71 | 1 / 5 |
| Packed XL, delayed refresh | 27.34 | 27.16 | 86 / 86 | 8 / 10 |
| Packed XL, 1152 × 768 delayed | 26.90 | 29.20 | 93 / 72 | 18 / 4 |
| Coherent XL correction | 27.95 | 27.06 | 96 / 98 | 4 / 14 |
| Packed HD, 640 × 352 | 28.95 | 29.63 | 76 / 65 | 5 / 1 |
| Packed XL, 1152 × 768 every frame | 28.51 | 28.12 | 109 / 92 | 7 / 5 |
| Packed XL, alternating frames | 27.82 | 28.58 | 112 / 94 | 16 / 9 |
| HD with temporal edge correction | 28.96 | 27.88 | 72 / 91 | 4 / 2 |

**There is a gap after decoding.** On the first 1080p Low WebGPU Small run, the revised worker delivered 29.99 fps. Edge encoded 29.98 and decoded 29.97. Its playback counters reported 482 drops and 26.05 displayed fps. On the reverse pass the same path started near 30 fps, then fell to around 26 fps for several windows. Both controls looked better. The stronger blur test and the additional redraw test reversed that comparison. It would be misleading to promise an across-the-board playback gain.

The redraw control changed the order again, added a receiver animation callback and ran for 121 seconds per case. WebGPU Small scored 27.53 / 27.89 before and 28.42 / 28.71 after. Across 96 full ten-second windows, animation callbacks averaged 57.69 Hz in windows below 27 displayed fps and 57.60 Hz in windows at or above 29.5. The document stayed visible at the sampled callbacks. Redraw frequency alone does not explain these drops. The additional observer changes the workload.

**We held back the 448 × 256 WebGL feature filter.** It saved 0.13 ms on Low in the worker, but lost three out of four paired playback comparisons. The initial runs were 27.30 / 28.65 against 28.95 / 29.46. The redraw control gave 29.32 / 28.08 against 29.15 / 29.53. It remains available as [bankTrial18](gl18-small.mjs) in the lab.

| Output and strength | Mask and path | Beta 17 displayed fps | Beta 18 displayed fps |
| --- | --- | ---: | ---: |
| 1080p Very High | WebGPU 448 × 256 | 26.56 / 28.91 | 29.54 / 29.48 |
| 720p Low | WebGPU 512 × 288 | 26.08 / 27.03 | 29.90 / 29.70 |
| 720p Very High | WebGPU 512 × 288 | 29.48 / 29.80 | 29.69 / 29.64 |
| 720p Low | WebGL HD | 28.89 / 28.20 | 28.27 / 28.87 |
| 720p Very High | WebGL HD | 28.56 / 27.75 | 27.27 / 29.47 |

All four updated WebGPU 720p calls met the playback target. The experimental delayed XL path did 28.03 / 27.99 on 1080p Very High, 28.94 / 29.03 on 720p Low and 26.95 / 28.44 on 720p Very High. These were fixed mask and output sizes. Normal calls still adapt to available resources.

### Timing and delivery experiments

Full packed XL averaged 29.92 processed, 29.65 encoded and 29.65 decoded fps. Even though almost every frame reached the decoder, the slowest ten-second window in each run was 22.8 and 26.7 fps. The [delayed motion policy](flow18.md) ran full XL on about 76% of frames. It reduced the receiver delay tail but also reduced playback. A favorable pair of 40-second tests, 29.56 and 29.01 fps, did not predict its sustained speed. Likewise, the first two 120-second runs with beta 17 Motion scored 24.51 and 23.99 fps here. Its previous 29.65 and 29.76 results were from different sessions.

The [sender probes](queue18.md) traced read, transfer, GPU waits, worker return and presentation. In one 32-second run with the 448 WebGPU control, p95 worker round trip was 36.6 ms. The p95 synchronous bitmap step took 0.1 ms. Probe waits can include queued work from earlier frames. Moving synchronization, changing queue limits, adjusting the jitter target and replacing the capture path gave inconsistent results. One track-generator clock experiment scored 28.19 / 27.02 against 28.38 / 28.78 on the full packed XL control. We kept the existing delivery path.

The [marked loop](fresh18.md) gave no evidence of extra sustained drift on WebGPU Small. Across 36-second runs, the change in timing relative to the nominal camera clock was +100 / +108 ms on raw video, +92 / +110 ms on Small and +57 / +21 ms on delayed XL. All 930 marker reads decoded without resets or repeats. We sampled every sixth presentation callback. The reads themselves cost up to 73 ms at p95 and the marker changed the image. These numbers cannot establish absolute latency or rule out duplication between samples.

A separate [picture comparison](codec18.md) sampled six thin strips in the protected sender track and matched them to exactly the same marked frame at the receiver. The hidden preview initially fired only about once per second, so we discarded that attempt. A reader on a clone of the protected track yielded 382 pairs across six trials. We used the 49 frame IDs common to all three codecs and weighted IDs equally. Pixel readback slows these runs. They are excluded from playback comparisons.

| Codec | Actual payload in this diagnostic | RGB error in levels | RGB PSNR |
| --- | ---: | ---: | ---: |
| VP8 | 3.30–3.36 Mbps | 1.60 | 41.48 dB |
| VP9 | 3.32–3.34 Mbps | 1.12 | 44.13 dB |
| H.264 | 0.39–0.47 Mbps | 4.58 | 31.50 dB |

VP9 preserved more detail at similar bitrate in this diagnostic. H.264 was operating at a much lower bitrate. We cannot attribute its difference to the codec alone. Separate unmarked XL calls gave 20.45 / 19.59 fps on VP9 against 27.18 / 21.53 on VP8, with large changes even in the control. There is no basis here for forcing a codec.

## Where the time went

These are synchronized workers producing 1920 × 1080 output on moving input. The values are milliseconds per frame, shown as median / p90 of eight-frame averages. For each row we ran the old and new paths in both orders. The 448 WebGL test has six runs per case. The other rows have four. HD and XL use the final matrix implementation applied to the beta 17 source after specialization. The matching production code was also checked in the live path and in separate image tests.

| Path and mask | Low before | Low after | Very High before | Very High after |
| --- | ---: | ---: | ---: | ---: |
| WebGPU 448 × 256 | 8.30 / 9.13 | 6.83 / 7.57 | 8.67 / 9.38 | 7.15 / 7.89 |
| WebGPU 512 × 288 | 9.64 / 10.54 | 7.66 / 8.58 | 9.98 / 11.60 | 7.88 / 8.56 |
| WebGL 448 × 256, lab only | 8.46 / 9.31 | 8.33 / 9.09 | 8.76 / 9.99 | 8.35 / 9.24 |
| WebGL HD 640 × 384 | 14.09 / 16.09 | 12.34 / 13.39 | 15.51 / 19.37 | 12.64 / 13.53 |
| WebGL XL 1280 × 768 | 30.08 / 32.46 | 26.53 / 30.28 | 31.30 / 35.03 | 27.01 / 28.79 |

At 720p, the 512 × 288 WebGPU worker fell from 9.25 to 7.37 ms on Low and from 9.05 to 7.48 ms on Very High. The 448 × 256 WebGL worker moved from 9.09 to 8.79 and from 9.29 to 8.93 ms. The mask size matters even with the same output resolution.

**WebGPU.** The encoder keeps channel groups in planes and reads adjacent pixels together. Four shared temporary buffers replace short-lived per-layer buffers. The skip tensors and residuals keep separate storage. The decoder retains its existing integer scales. At the end, a gather centered on the guidance footprint checks for complete opacity or transparency. Only mixed neighborhoods need full color guidance. Fully covered samples can avoid background work. We kept the same quantization, output size and fallbacks.

- Graph-only medians over 32 rounds dropped from 4.37 to 3.46 ms at 448 × 256 and from 5.92 to 4.30 ms at 512 × 288. The same layout on the lab HD graph reduced 9.73 to 6.58 ms. The graph still runs the full set of operations.
- In the 448 × 256 Low profile, median device inference dropped from 4.69 to 3.67 ms and final composition from 1.19 to 0.84 ms. History stayed near 0.14 ms. Isolation and two filter passes together took about 0.29 ms afterward. Median CPU upload submission was 0.35 ms on both paths. Additional GPU timestamps perturb these measurements. The table above uses uninstrumented runs.
- The [allocation audit](memory18.mjs) counts distinct buffer requests including the input and parameters. For Small at 448 × 256, 155 requests totaling 8,463,176 bytes fell to 116 totaling 6,301,128 bytes. That saves 2.06 MiB. At 512 × 288 the saving is 2.65 MiB. Driver padding, unrelated camera textures and physical memory traffic are outside this calculation. The historical `bytes` field in the graph CSV sums expansion bindings across dispatches. It counts shared storage repeatedly.
- In the experimental XL graph, specializing the stem, concatenation and RGB head and flattening decoder dispatches reduced the wide layout from 14.84 to 13.21 ms. It won 27 of 30 paired rounds with identical outputs to the wide layout. The full-mask moving worker ran around 18 ms on Low. Alternating full and predicted frames reduced this to 12.71 ms. Increasing the fraction of predicted frames had a visual cost.

**WebGL.** The [desktop matrix change](gl18-final.md) pairs original binary16 values and reads two texels per 4 × 4 matrix instead of four. The bytes and arithmetic precision stay the same. The worker keeps its working program and weights until an asynchronous replacement passes a separate draw. Failed probes keep the original path. The public 448 × 256 path keeps the original last feature filter.

**Equivalence checks.** The final WebGPU graph matched the prior integer output in all 160 comparisons across eight shapes. Full protected pictures matched in 468 WebGPU and 90 WebGL comparisons for the paths chosen for release including portrait, odd dimensions, I420 input, all five strengths and replacement. Those 90 specialized WebGL checks also matched before history and compositing. The 135 additional comparisons on the rejected 448 WebGL filter matched too. The test suite also simulates failures in linking, texture allocation, uploads and first draw. These checks cover the measured workload and driver. They cannot guarantee numerical identity on every browser.

## Which models held up in motion?

We trained 15 [spatial corrections](staged18.md) directly for a 960 × 576 intermediate grid, 14 [paired fits with and without history](temporal18.md), and six [first-stage variants](coarse18.md). The aim was to spend extra work only where the uncertainty map said it might help. The correction predicts at the lower resolution, then uses the original camera image for the final 1080p edge. The training losses separate missing new foreground from a trail left behind. They include difficult backgrounds, small and off-center people and rapidly moving edges.

The main test has 528 consecutive labeled frames across 11 unseen clips. All results below are opacity points. Smaller is better. XL uses a 1280 × 768 mask unless noted. The HD paths use 640 × 384 unless noted. “Delayed” reuses motion information from a previous frame. “Coherent” limits the correction to areas where the motion signals agree.

| Path | Whole image | Moving edges | Entry loss | Trail | Stable flicker |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebGL Small | 3.301 | 24.96 | 24.72 | 15.45 | 2.038 |
| WebGL HD | 2.302 | 20.42 | 17.10 | 15.27 | 1.992 |
| Beta 17 Motion on HD | 2.339 | 19.62 | 15.09 | 17.79 | 2.283 |
| WebGPU HD at 640 × 352 | 1.796 | 20.83 | 17.95 | 15.45 | 1.757 |
| HD with temporal edge correction | 2.404 | **18.85** | 14.74 | 16.40 | 2.630 |
| WebGL XL reference | 2.479 | 23.21 | 16.01 | 20.83 | 1.423 |
| Packed XL | 2.447 | 22.97 | 15.66 | 20.70 | 1.432 |
| Packed XL with delayed refresh | 2.452 | 23.34 | 16.34 | 20.83 | 1.457 |
| Packed XL on alternating frames | 2.469 | 24.15 | 17.04 | 22.00 | 1.381 |
| XL with full temporal correction | 2.474 | 20.85 | 12.92 | 20.85 | 1.774 |
| XL with coherent correction | 2.459 | 21.74 | 14.05 | 21.27 | 1.458 |

The coherent version cut moving-edge error by 1.47 points relative to WebGL XL. The paired 95% clip bootstrap interval for the difference is −1.81 to −1.02. Its whole-image difference of −0.020 points spans −0.109 to +0.035. Stable flicker rose by 0.035 points with an interval of −0.075 to +0.163. These are exploratory comparisons across many candidates. We resampled whole clips 10,000 times to keep consecutive frames together. The intervals describe variation in this small sample.

### Why the winner changes

Two clips with overlapping people account for about three quarters of the reference XL error. The per-clip whole-frame errors are 10.84 and 9.92 on videos 112 and 154. Smaller networks made different mistakes. The 640 × 352 result looks particularly good here, but its whole-image error on the earlier eight scenes was 1.97 against XL's 1.44. Its moving-edge error on the separate stress clip was 25.49 against XL's 14.22. Averaging these cases together would hide a material risk.

The additional official test clip includes two overlapping foregrounds with raised arms. The coherent XL correction recovered new foreground faster, lowering entry loss from 9.49 to 7.32. It left a much stronger trail, 18.42 against 13.38. Overall moving-edge error rose to 15.49. Plain packed XL held up better at 14.14, with 2.25 flicker against 2.32. It is the safer direction for another device trial.

The same tradeoff appears in the controls.

- On eight earlier full-HD scenes, giving the HD edge network a previous mask reduced moving-edge error from 21.61 to 21.17 and trails from 18.65 to 17.78 against the matched single-frame model. Whole-image error barely changed.
- On 22 earlier 720p clips, coherent XL scored 2.12 whole and 19.14 moving against 2.14 and 20.37 for WebGL XL. Stable flicker was 1.78 against 1.75. The 720p motion statistic weights clips equally. Compare methods within each set.
- A [second model for missing people](rescue18.md) improved whole-image error from 1.48 to 1.35 on the earlier native set. It made no measurable improvement on the 11 new clips. A safeguard that only reacts to an empty mask cannot fix a wrong but confident mask.
- [Motion prediction](flow18.md) skipped 105 of 528 heavy passes in deterministic replay. Replay waits for the previous motion score. A real call consumes just one asynchronously mapped word and requests full XL if the score arrives late. Predicting every other frame cost more moving-edge accuracy, particularly on the stress clip at 17.36. Scene cuts and newly visible fingers are reasons to keep full inference as a control.
- Deleting one XL residual block lowered whole error to 2.12 on the main test and raised it to 10.37 on the stress clip. Halving channels saved 2.3 ms on the graph benchmark but raised its label error from 0.69 to 28.68. The [XL experiments](xl18.md) include narrower layers, signed ranges, tiling and fitted approximations. These did not justify replacing the full model.

### What the blur looks like in numbers

We generated a separate [linear-light Gaussian reference](optics18.py) from the original colors and the supplied labels. It keeps full resolution and blurs background color and coverage before compositing. It does not use the application's downsampling or shortened edge radius. Across 12 single images, errors below are mean absolute 8-bit RGB levels. They include segmentation differences. The four webcam masks are proxy references. This comparison cannot rank the naturalness of hair detail or motion.

| Renderer | Low, whole | Low, boundary | Very High, whole | Very High, boundary |
| --- | ---: | ---: | ---: | ---: |
| WebGPU Small, beta 18 | 0.53 | 5.51 | 1.72 | 11.60 |
| WebGL XL | 0.50 | 5.70 | 1.76 | 12.62 |
| Packed XL | 0.51 | 5.68 | 1.75 | 12.57 |
| Coherent XL | 0.52 | 5.88 | 1.77 | 12.79 |

The effect of the blur strength on boundary error is larger than the difference between these four renderers. Dropping filter reads by pairing taps changed individual channels by up to 18 levels. Even the guarded version changed up to four. We retained the current sampling pattern. The [blur notes](blur18.md) show why pairing taps is less accurate near a changing blur radius.

## Next priorities

1. **Test full packed XL on more devices and longer footage.** It was closest to reference quality on both tests taken together. Start with unmodified masks on each frame. Compare 1280 × 768 with 1024 × 640 on longer clips containing fast hands, hair, tiny people and overlapping faces. The current study does not establish mobile support or power draw.
2. **Locate the post-decode losses.** Run the same marked input on two physical devices. Separate the sender and receiver loads, compare foreground and background playback, and correlate frame presentation with decoder timestamps and browser tracing. Check how often a slow window appears over five minutes. A faster model alone cannot fix frames the receiver already decoded.
3. **Tune the correction for exits and occlusion.** Keep the conservative temporal correction as a control. Penalize a stale foreground after a moving object uncovers the background. Train on more scene transitions and measure each direction separately. Reserve new clips for the next decision. Require compatible training rights before distributing a checkpoint.

## Measurement files

The [run table](measurements/runs18.csv) identifies settings. The [calls](measurements/calls18.csv) and [windows](measurements/windows18.csv) give end-to-end rates. [Sender intervals](measurements/sender18.csv) and [probe phases](measurements/phases18.csv) cover queue experiments. For the image comparison see [coded frames](measurements/codec18.csv) and [shared patch scores](measurements/patch18.csv). [Worker](measurements/worker18.csv), [device and CPU](measurements/timing18.csv) and [graph](measurements/kernels18.csv) tables describe costs. The quality tables contain [sequence summaries](measurements/video18.csv), [individual scenes](measurements/scenes18.csv) and [color differences](measurements/colors18.csv).

In these tables `control` denotes WebGL and `shipped` denotes the original WebGPU integer path. The `release18` flag selects the updated implementation. `bankTrial18` identifies the 448 WebGL experiment, which was removed before release. `blind` rows use the unseen clips. `hard` rows are the separate official test example. The timing columns use milliseconds unless marked otherwise. For the packed XL playback paths we use quality from the corresponding wide graph with the same grid and motion policy. The kernel comparisons checked equality on ten validation inputs. As a final check, the optimized 1280, 1152 and 1024 layouts reproduced all reported per-scene measurements on the 576 held-out frames at each size. See the six rows with `VerifyXL` in the run name. The delayed method also has a separate replay with its optimized layout.

## How to read the measurements

We ran Edge 159.0.4402.55 on Windows with a Ryzen 5 5500U and integrated Radeon graphics. ANGLE reported D3D11 and driver 31.0.21923.11000. There was one GPU experiment at a time. Training and GPU timing used separate windows. We kept all camera and microphone devices closed. No trials needed a public relay. These results describe this machine and this browser.

- **Graph** measures just the segmentation graph. The [kernel trials](kernel18.md) use repeated, synchronized batches and rotate the order. The 28-image request for final checks exhausted the 20 available validation images. The same 20 images at eight shapes give 160 comparisons.
- **Worker** includes camera texture preparation, inference, history, blur, compositing, and handoff. An eight-frame average includes seven intervening handoffs and a final synchronization. Wall time also includes getting the first frame ready. We use the median of the per-run batch medians and the median of the per-run 90th percentiles. These percentiles say nothing about the worst individual frame. Separate profiling collects [WebGPU timestamps](https://www.w3.org/TR/webgpu/) or [WebGL timer queries](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/). CPU submission overlaps GPU execution.
- **Call** includes two local WebRTC endpoints, a preview and receiver playback. The source is a ten-second loop of a 1920 × 1080 webcam recording at 30 fps. Each case warms for two seconds after negotiation. Long trials use the unmarked source, the normal VP8 path, a 3.5 Mbps ceiling and a reversed second round. We measure frames actually presented using the video element's total frame count less dropped frames. We check final decoder dimensions and the size of every sampled presentation. The receiver runs headless, so these measurements end at browser playback. They exclude physical display scanout, Internet jitter, meeting UI load and other conference participants.
- **Pacing** measures presentation callback gaps separately. A stall means a gap of at least 100 ms. A skipped callback need not mean a dropped frame. The receive-to-display field measures from the browser's receive time to expected display time. It excludes sender capture, preprocessing and transport. The [marker experiment](fresh18.md) estimates changes in delay relative to the camera cadence. Absolute camera latency remains unknown. When available, five-second CPU and memory readings describe the whole computer. They cannot isolate Edge's power or utilization.
- **Image quality** uses full 1920 × 1080 alpha maps in presentation order, with a reset at every clip. Each score is an absolute difference on a 0 to 100 scale. Lower is better. A boundary pixel is within 18 pixels horizontally and vertically of the transition at 50% opacity. Fast motion pools pixels where reference alpha changed by at least 64 of 255 between adjacent frames near either boundary. Entry counts missing opacity on arrival. Trails count excess opacity on departure. Stable-edge flicker measures change in prediction error where reference alpha changed by at most two levels. Other scores give each clip equal weight. See the [scoring code](video.js) and [region definitions](score.js).
- **Holdout** uses 11 full-HD clips from training shard 2 that this project kept out of fitting and tuning. Their 17 foreground object IDs are disjoint from the earlier training and evaluation manifests. A separate stress clip comes from the official test shard and has two other IDs. We screened the source labels and froze the candidate list before scoring. Each clip covers 48 consecutive frames, indices 36 through 83. The 576 frames cover 19.2 seconds in total. This is a small sample of composited scenes. The IDs do not establish person identity. Hair, fingers, overlapping faces and real camera noise need longer, independently annotated footage.
- **Earlier sets** include 192 native frames across eight scenes, 176 frames across 22 clips at 720p and 32 frames from four webcam clips. Those sets informed design decisions. The webcam probes and independently labeled tests measure different things. We use the earlier native set to check whether findings transfer. We did not train or select another checkpoint on the final clips.

## Reproducing the results

The [run list](measurements/runs18.csv) gives the parameters of complete trials. Start with the released code at this revision and a Git checkout that includes beta 17 commit `d2fe3e15ae9ef8bf727f8880fbcb752b5585af30`. Run commands in `meet/`. To inspect the numbers alone, use Python 3.11 or later with no external packages. The second command rebuilds the chart.

~~~powershell
python -B benchmarks/hd/review18.py
python -B benchmarks/hd/chart18.py
~~~

To rerun browser experiments, follow the [beta 17 setup](STUDY17.md#reproduction) for the private data tree, browser, original models and camera recording. Set `HD` to a local directory outside the site. Keep `PLAYWRIGHT_PATH`, `CHROME_PATH` and `XL_WEIGHTS` from that setup. Copies of the earlier `local` and `uncertain` fits belong under `round18`. The [staged](staged18.md#reproduction), [temporal](temporal18.md#reproduction), [encoder](coarse18.md) and [XL](xl18.md) notes describe how to generate additional fits. Training inputs, fitted parameters and recordings stay outside the repository.

The [VRM-10K data notes](real-motion.md#data-and-separation) give the source, revision and noncommercial terms. Put `train-00002-of-00165.parquet` and `test-00000-of-00018.parquet` from that revision in the new lab directory. The [holdout builder](holdout18.py) checks both file hashes. It uses PyArrow, Pillow and FFmpeg. Catalog generation records foreground exclusions for the second shard. The [optical target builder](optics18.py) uses NumPy and OpenCV. The recording and marked copy require about 1.9 GB together.

~~~powershell
$env:LAB = "$env:HD/round18"
$env:SOURCE18 = '17'
$env:BURST16 = "$env:HD/round15"
$env:R15 = $env:BURST16
$env:R17 = "$env:HD/round17"
$env:TEST_CAMERA = "$env:LAB/meeting.y4m"
ffmpeg -nostdin -v error -threads 2 -i "$env:R15/data/6.mp4" -an -pix_fmt yuv420p -f yuv4mpegpipe "$env:TEST_CAMERA"
python -B benchmarks/hd/fresh18.py "$env:TEST_CAMERA" "$env:LAB/marked.y4m"
python -B benchmarks/hd/holdout18.py --catalog
python -B benchmarks/hd/holdout18.py --extra --ids 111 112 114 115 127 137 139 141 144 154 156
python -B benchmarks/hd/holdout18.py --name hard --ids 13
python -B benchmarks/hd/optics18.py
~~~

The [runner](repeat18.py) reconstructs isolated settings from the CSV, including the pinned control modules. In direct `bench:hd` commands use `SOURCE18=17`. The `release18` flag then selects the code in this checkout instead. The trial adapters operate in memory. Keep GPU runs serial. A system-wide Windows performance counter log is optional. Fresh runs refuse to overwrite previous output.

~~~powershell
python -B benchmarks/hd/repeat18.py shippingGraph448x256 releasespeed18H1080
$base = $env:LAB
$env:LAB = "$base/repeat"
python -B benchmarks/hd/results18.py shippingGraph448x256 releasespeed18H1080
$env:LAB = $base
~~~

[Results validation](results18.py) checks row counts, order, motion denominators, dimensions, codec and playback counters. For all runs use `--list benchmarks/hd/measurements/runs18.csv` with a complete set of local logs. Only numeric observations and trial settings are published. Interrupted probes, missing pairs, compilation failures and partial logs cannot stand in for a complete comparison.
