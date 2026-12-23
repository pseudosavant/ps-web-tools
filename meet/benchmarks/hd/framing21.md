# Gentle framing on one camera tile

[Try the illustrated comparison](https://pseudosavant.github.io/ps-web-tools/meet/benchmarks/hd/framing21.html). Select a movement, scrub through the seven-second replay and compare the fixed crop, instant follow or the earlier tracker. Try **Two people** and **Full frame**. The demo runs without a camera, a model download or a meeting.

**Use an optional adjustment on one cropped remote camera.** The [viewer prototype](framing21-viewer.js) moves the visible part of a landscape video horizontally. It never changes zoom, the transmitted image or the sender's settings. It stays out of screen shares, self view, full-frame playback, very narrow crops and tiles under 220 CSS pixels on either side. The [meeting viewer](../../framing.js) now uses this approach when explicitly enabled in Camera settings.

## Motion

The [controller](framing21.js) observes the midpoint of the two detected eyes. It does no identity or gaze matching. A centered face gets room to move. An offset must persist on the same side for at least 1.2 seconds, with at least three observations and a second, larger check. The initial threshold is 4% of the source width on square tiles. It increases to 6.5% of the visible width when that is larger.

The median target stays fixed during each glide. A 1.2-point allowance avoids insisting on perfect centering. The crop can move up to 9% either side of the source center at a peak speed of 5.5% per second. It rests at least 1.6 seconds between moves. An 18-point travel budget replenishes over 20 seconds. A missing or conflicting observation can stop motion early.

The [replay](framing21-score.mjs) uses the same 14 ten-second [VCD recordings](webcam.md) and seven synthetic pairs as [the earlier study](framing20.md). The 448-pixel detector supplied 695 single-face observations for scoring at 5 Hz. It is a proxy with no human labels. The crop runs at 30 fps. Four starting phases sample the same footage. Values are averages across those phases.

| Square tile | Mean / p95 eye offset | Mean travel per 10 s | Time in motion | Largest frame step |
| --- | ---: | ---: | ---: | ---: |
| Fixed | 9.92% / 24.82% | 0 | 0 | 0 |
| Immediate, 2.5 Hz | 1.27% / 4.35% | 23.86% | 0.79 s | 16.04% |
| Earlier conditional controller | 5.45% / 19.32% | 5.65% | 1.70 s | 0.20% |
| Fixed target, cubic easing | 5.82% / 21.01% | 4.69% | 1.29 s | 0.18% |
| Bounded viewer | 6.00% / 21.08% | 3.54% | 1.23 s | 0.18% |

Offset is relative to visible tile width. Travel and frame steps use source width. A frame with any movement counts toward time in motion, including an instantaneous jump. The earlier conditional controller probes at 160 pixels every 400 ms with a 448-pixel confirmation at most every 1.2 seconds during displacement.

The bounded viewer reduced travel by 37% and moving time by 27% relative to that earlier controller. Average eye offset increased by 0.56 percentage points. The fixed view cut into a reference face box on 11 of 695 samples. The bounded viewer avoided all 11 and had no reversals on these clips. On a 3∶2 tile, offset changed from 6.61% fixed to 4.50% with gentle framing.

A sweep covered 216 combinations of waiting time, threshold, speed and target allowance. Further tests varied travel bounds, sampling policy and easing. The same clips helped choose these settings. The numbers describe this small sample. They cannot establish what all viewers will prefer.

### A gentler stop

The [minimum-jerk trajectory](https://graphics.cs.cmu.edu/nsp/course/15-464/Fall05/papers/flashHogan.pdf) inspires a fifth-order easing function with zero velocity and acceleration at both ends. The synthetic comparison below keeps the same peak speed over a nine-point move. Measurements use finite differences at 30 fps. Acceleration and jerk are in source-width percentage points per second squared and cubed.

| Curve | Glide | Peak acceleration | Peak jerk |
| --- | ---: | ---: | ---: |
| Cubic | 2.47 s | 8.72 | 192.27 |
| Eased start and stop with a constant middle speed | 2.47 s | 10.07 | 44.33 |
| Fifth order | 3.07 s | 5.52 | 16.90 |

The fifth-order glide takes 0.6 seconds longer and has 91% lower peak jerk than cubic. This measures an uninterrupted pan. Losing a face or seeing two people deliberately interrupts a glide.

A 14-point shift at the one-second mark started moving the crop 1.23 to 1.83 seconds after the shift. After a long stationary interval the first movement could take about 2.8 seconds. A brief 0.8-second lean, small motions while talking, repeated rocking and rapid alternating positions produced no pan. A nine-point limit leaves some offset for larger movements.

A separate sweep simulated the person returning to center mid-glide. The controller can preserve the current speed and ease to a stop over the next 400 ms when it sees a gradual return. A sudden jump or lost subject still stops immediately. Across 780 synthetic trajectories, mean extra travel after passing the eyes fell from 0.86 to 0.28 points. The 95th percentile dropped from 2.14 to 0.93 points. The sweep combines three displacements, two directions, 13 return times, five return speeds and two sampling phases.

### When someone else appears

The [worker](framing21-worker.js) normally probes a 160-pixel image every 800 ms. After 2.4 quiet seconds, that interval doubles. While deciding whether to move it probes every 400 ms. A 320-pixel check must agree with the smaller detection within four points before starting. While panning, the larger check replaces the small one at each observation. Seeing multiple faces suppresses new motion for at least two seconds.

* In 196 correlated replays, the view stayed still when pairs appeared at launch or after a centered subject. These combine seven pairings, seven start times and four phases.
* A second test switched from an off-center subject to a pair at six times and four phases. Of 168 trials, 154 had started moving before the switch. Checking at 320 pixels every 1.2 seconds allowed 10 trials to continue moving after the first new observation. Using 320 throughout motion reduced that count to zero. The greatest drift between onset and the next check in these trials was 1.28 source-width points.
* The detector can miss a second face, especially with occlusion, poor lighting or a small background figure. Synthetic pairs cannot rule this out. The controller cannot tell two similarly placed people apart.

## Local processing

The [dedicated WebAssembly generator](framing21-kernels.mjs) and [inference code](framing21-network.js) run [OpenCV YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) on a single CPU thread. The [local builder](framing21-build.mjs) verifies the model digest, repacks the weights and removes unused prediction channels. The detector retains face confidence, the box and two horizontal eye coordinates. The score cutoff is 0.75. Overlapping proposals use 0.3 intersection over union. It stops after finding two faces.

The ordinary graph runtime is unnecessary for this fixed model. The first layer reads padded RGBA bytes directly. Adjacent outputs can share weights, spatial filters can reuse four neighboring pixels and two layers can pool before writing a full intermediate. The latter avoids about 0.94 MiB of logical reads and writes per 160 × 90 probe. This is an operation count. CPU caches affect off-chip bandwidth.

The integer experiment stores weights for intermediate 1 × 1 convolutions in signed 8-bit or 16-bit slots. The wider version uses 11 significant signed bits so 64 products with signed 16-bit activations fit a signed 32-bit accumulator. Each output channel has its own scale. Inputs use a fixed factor of 2,048. Other layers remain FP32. [WebAssembly SIMD](https://github.com/WebAssembly/simd/blob/main/proposals/simd/SIMD.md) supplies integer dot products. A separate [relaxed SIMD](https://github.com/WebAssembly/relaxed-simd) experiment allows floating-point multiply-add fusion.

### Detector results

Edge 159.0.4402.55 on the Ryzen 5 5500U ran the [numerical sweep](framing21-verify.mjs) with GPU acceleration disabled. We timed 21 kernel variants on a single CPU thread. At 160 pixels, the basic model took a median of 1.6 ms per inference. Sharing adjacent outputs and four spatial taps brought that to 1.2 ms. Allowing multiply-add fusion brought it to 1.0 ms. The best integer model with pooling inside the depthwise filter took 0.9 ms. Each had ten warmups followed by six blocks of sixteen calls, alternating order. The table below includes more work.

| Kernel | WASM + weights, bytes | 160 median / p95 ms | 320 median / p95 ms | Count differences |
| --- | ---: | ---: | ---: | ---: |
| Strict FP32, adjacent outputs | 212,035 | 1.3 / 1.8 | 4.6 / 6.1 | 0 |
| Strict FP32 with fused pooling | 213,150 | 1.3 / 1.7 | 4.6 / 5.6 | 0 |
| Relaxed SIMD FP32 | 211,465 | 1.2 / 1.6 | 4.1 / 5.7 | 0 |
| Integer mix, 16-bit slots | 133,609 | 1.2 / 1.5 | 4.6 / 5.8 | 1 |
| Integer mix, 16-bit slots and fused pooling | 134,724 | 1.2 / 1.5 | 4.1 / 4.9 | 1 |
| Integer mix, 8-bit weights | 92,649 | 1.4 / 1.8 | 4.6 / 6.2 | 11 |

Timings include resizing a 448 × 252 canvas, reading pixels, packing, running inference, decoding and clearing the reusable scratch space on 700 solo observations at each size. They exclude full HD video extraction and worker messaging. The [previous ONNX Runtime study](framing20.md#eye-detection) measured 5.6 and 18.8 ms at 160 and 320 pixels on this laptop. Those measurements came from an earlier session.

Each count comparison covers 4,200 observations at 160, 224, 320 and 448 pixels. Only zero, one or two or more faces matter. All three FP32 variants agreed with the reference counts. The largest eye difference was below 0.000006% of source width. The 16-bit and 8-bit experiments reached 0.57% and 1.14% respectively among matching counts. No saturation occurred in a subset of 74,928,000 inspected input activations for the 16-bit mix. Their maximum was 8.08. Real scenes may exceed this range.

For the recorded square-tile replay, summing sampled detector times gave 3.15 ms per second with strict FP32, 2.86 with relaxed FP32 and 2.84 with the pooled integer model. **Prefer FP32** for now. The integer path changed a detection and had little advantage once the whole pipeline was included. Use strict SIMD on devices without relaxed SIMD.

Twenty probe and confirmation size combinations were also tested before the later minimum face-size safeguard. At 96 pixels, the small probe found a single face in only 455 of 700 solo samples. At 160 it found 662. Pairing 160 with a 224-pixel confirmation caused 41 unintended pans in 196 pair trials. At 288 and 320 pixels there were zero. The estimated difference between those two was only 0.15 ms per second. Keep 320 until more group scenes are tested.

## Playback

The [browser checks](framing21-check.mjs) exercised the demo at 320, 390 and 1280 CSS pixels, including dark mode, reduced motion, backward seeking, alternate views and all four presets. A separate test mounted the meeting's actual `CallView` and CSS with signaling and app startup omitted. The 364 × 364 remote tile followed a recorded person, survived a redraw and restored full frame when the ordinary fit control was clicked. Video playback continued.

The [playback harness](framing21-play.mjs) plays local recordings into a separate video element. Tests include direct 1920 × 1080 tracks and local WebRTC calls. Each window lasts 8.5 seconds. A test observer checks the worker message shape and the one-frame limit. Worker times include reading the frame, resizing, inference and clearing buffers. They include any wait for a GPU readback. They exclude initial worker creation, video decode and browser compositing. They are elapsed time, so they cannot predict battery life.

### Frame input

The first run spent **24.1 of 28.1 worker ms/s** getting detector pixels from the direct HD tracks. We compared alternatives on one quiet recording and one that caused a full nine-point glide. Each row uses the strict FP32 detector. Measurements are worker milliseconds per playback second.

| Input | Quiet | Pan |
| --- | ---: | ---: |
| Software canvas at each requested size | 13.51 | 49.04 |
| Request accelerated canvas at each size | 10.37 | 21.12 |
| [Native I420 or NV12](framing21-planes.js) | 9.76 | 24.50 |
| Resize a bitmap on the page | 7.46 | 19.92 |
| Resize a bitmap inside the worker | 8.56 | 24.73 |
| Draw once at 320 in the worker and sample that canvas | 7.79 | 20.84 |

The bitmap on the page also cost 0.49 and 2.51 ms/s in measured main-thread work, compared with 0.08 and 1.86 for the intermediate canvas. The [native copy](https://developer.mozilla.org/en-US/docs/Web/API/VideoFrame/copyTo) still transfers entire planes. It supports a limited set of dimensions and color matrices, with the canvas path for other inputs. A request for accelerated drawing leaves the final hardware choice to the browser.

The initial unconstrained loopback calls displayed 480 × 270 video. The native path fell back at this size. One accelerated-canvas window and one worker-bitmap window each dropped 23 frames in these calls. Direct HD playback and negotiated WebRTC playback are separate measurements.

### Across all 14 recordings

Drawing the incoming frame once to a 320-pixel intermediate canvas lets both detector sizes use that same small image. The second full pass also enabled the minimum size check described below. Both passes used the single-threaded strict FP32 model with paired outputs and four-pixel depthwise filters.

| Direct 1080p playback | Software canvas | Intermediate canvas |
| --- | ---: | ---: |
| Worker elapsed ms/s | 28.07 | 14.14 |
| Of which input ms/s | 24.10 | 10.25 |
| Measured main-thread ms/s | 0.82 | 0.83 |
| Request to response, median / p95 ms | 18.2 / 47.0 | 9.9 / 18.9 |
| Displayed frames/s | 29.92 | 29.95 |
| Clips with a pan | 8 of 14 | 8 of 14 |

The second pass used 160 requests, including 56 larger checks. On the three quiet clips numbered 3, 6 and 9, it used 7.45 worker ms/s and 0.09 measured main-thread ms/s. Main-thread times cover frame creation, submission and the animation callback. The model's linear memory grew from 0.75 MiB for a small probe to 2.19 MiB after a 320-pixel check. This excludes browser and video buffers.

One initial live composite of clips 7 and 8 panned 7.39% despite a second person being present. The 5 Hz replay had missed this failure. A small, apparently solitary face can be one member of a group. The viewer now requires the sole detected face to cover at least 10% of source width. Even a tiny second detection still rules out movement. This safeguard also leaves distant individuals stationary. All seven live composites held still in the second pass. The two-video composition harness itself averaged 24.68 fps.

We then repeated that troublesome pairing eight times. We crossed the two input methods with the old 5% minimum and the new 10% minimum, then reversed the order. Three of four 5% trials panned incorrectly, including both that used the intermediate canvas. All four 10% trials stayed still. The limited sample supports keeping the size check. It does not guarantee that a group will always be detected.

For the explicit HD check, the local sender requested resolution priority, a 30 fps ceiling and a 10 Mbps maximum. Both receiver windows stayed at 1920 × 1080. The quiet clip displayed 28.94 fps with two dropped frames and 8.32 worker ms/s. The moving clip displayed 28.47 fps with eight drops and 20.34 worker ms/s. These are single-laptop software-loopback results, including both encode and decode. They do not measure separate devices, public networks or simultaneous background effects.

### Repeatability

We repeated each input method twice with the same two recordings, reversing order within each pair of trials. Each table cell gives both window measurements. The HD loopback receiver stayed at 1920 × 1080 throughout the eight repeated calls.

| Playback | Direct read, worker ms/s | Intermediate, worker ms/s | Direct read, fps | Intermediate, fps |
| --- | ---: | ---: | ---: | ---: |
| Direct, quiet | 12.57 / 13.55 | 10.70 / 7.87 | 29.87 / 29.85 | 29.99 / 29.99 |
| Direct, pan | 32.85 / 32.21 | 20.17 / 20.35 | 30.00 / 30.00 | 30.00 / 30.00 |
| WebRTC, quiet | 14.81 / 12.48 | 8.03 / 6.96 | 28.82 / 28.94 | 28.23 / 25.76 |
| WebRTC, pan | 38.07 / 44.85 | 20.38 / 21.74 | 28.70 / 29.17 | 29.17 / 29.05 |

**The intermediate canvas consistently reduced measured worker elapsed time.** Displayed frame rate was less predictable. One quiet HD call dropped 30 frames even though its detector had the lowest elapsed time in that comparison.

### Cost with framing off and on

A final 16 windows compared the intermediate-canvas viewer with the default centered tile. Each pair ran in both orders. These means have only two windows per condition. A [browser process counter](https://chromedevtools.github.io/devtools-protocol/tot/SystemInfo/#method-getProcessInfo) supplied cumulative CPU time across threads. One fully occupied core would be 1,000 CPU milliseconds per second. The totals include the other work of this test browser. Three windows had one process appear or disappear, so only processes present at both ends contributed.

| Playback | CPU ms/s off | CPU ms/s on | Displayed fps off | Displayed fps on |
| --- | ---: | ---: | ---: | ---: |
| Direct, quiet | 169 | 181 | 30.00 | 29.88 |
| Direct, pan | 177 | 204 | 29.99 | 30.00 |
| HD WebRTC, quiet | 1,600 | 1,645 | 28.06 | 26.88 |
| HD WebRTC, pan | 1,628 | 1,744 | 28.82 | 28.53 |

Both direct playback pairs used more CPU with framing. The WebRTC CPU differences ranged from −11 to +159 ms/s. This is too variable to isolate a precise detector cost from encoding, decoding and compositing. The quiet loopback frame-rate loss warrants more testing. Keep framing opt-in and restricted to one large tile. The next check should use a separate sending computer, real multi-person scenes and mobile browsers.

### Privacy and integration

The external worker receives one [transferable frame](https://developer.mozilla.org/en-US/docs/Web/API/VideoFrame) at a time. It clears image and working buffers after a sample and keeps only short-lived tracking state. The page receives the CSS position, easing parameters and next check time. A benchmark observer can also request operation timings. The detector is separate from background segmentation. It needs no camera permissions or raw input from the sender.

Use `createViewer({load, input:'stage'})` for the recommended intermediate canvas. The plain canvas option remains available for baseline comparisons. The loader takes an abort signal and returns the matching `binary` and `weights` byte buffers. The consumer owns a single viewer instance. Start it only after an explicit choice on a remote camera. Supply trusted local assets and call `stop()` on opt-out, tile replacement or leave. The prototype also stops for reduced motion, hidden pages, ineligible crops, paused playback, lost tracks and failures. It restores the original crop and leaves the media stream running. The [worker's own content policy](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers#content_security_policy) matters when hosting compiled WASM. Keep the model, WebAssembly and [YuNet MIT notice](https://github.com/opencv/opencv_zoo/blob/main/models/face_detection_yunet/LICENSE) together for any future redistribution.

A square crop of a 16∶9 image shows 56.25% of the source width. Counting the full motion envelope on both sides requires 74.25%. A fixed central 75% span covers that motion with 7.2 extra pixels on each side at 1920 pixels wide. The [combined playback test](region21.md#tracking-during-a-call) checked this envelope during a call. Filtering and rounding may need more margin. A 3∶2 tile or full view can require the entire width. Never send measured crop positions, motion timing or landmarks to peers.

## Reproduction

Start in `meet` with the [earlier setup](framing20.md#reproduction), including the 14 local MP4s, `round20framing/detect.onnx`, the ONNX Runtime Web package and the earlier private `run.json`. Keep both labs outside the repository. Browser routes supply only local fixtures. The playback test uses the recorded video track and local WebRTC with an empty ICE server list. It never opens a physical camera.

~~~powershell
$env:LAB = "$env:HD/round21framing"
New-Item -ItemType Directory -Force -Path $env:LAB
npm.cmd install --prefix $env:LAB --no-save --ignore-scripts --no-package-lock wabt@1.0.37
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/face_detection_yunet/LICENSE' -OutFile "$env:LAB/YUNET-LICENSE"
node --test benchmarks/hd/framing21.test.mjs
node benchmarks/hd/framing21-score.mjs
node benchmarks/hd/framing21-score.mjs --grid | Out-File -Encoding utf8 "$env:LAB/grid.json"
node benchmarks/hd/framing21-score.mjs --curves
node benchmarks/hd/framing21-score.mjs --turns
node benchmarks/hd/framing21-score.mjs --joins --small-faces
node benchmarks/hd/framing21-build.mjs
node benchmarks/hd/framing21-check.mjs
node benchmarks/hd/framing21-verify.mjs
$env:TRACES = "$env:LAB/both.json"
node benchmarks/hd/framing21-score.mjs --scales --small-faces
Remove-Item Env:TRACES
node benchmarks/hd/framing21-play.mjs
node benchmarks/hd/framing21-play.mjs --inputs
$env:VIEWER_INPUT = 'stage'
node benchmarks/hd/framing21-play.mjs --candidate
node benchmarks/hd/framing21-play.mjs --repeat
node benchmarks/hd/framing21-play.mjs --account
~~~

The comparison page needs only a local static server. Use `npm start` from `meet`, then open [the demo](http://127.0.0.1:4173/meet/benchmarks/hd/framing21.html). The live detector is exercised separately by the [playback harness](framing21-play.mjs). The model, generated binaries, raw observations and individual playback traces stay in the private lab.
