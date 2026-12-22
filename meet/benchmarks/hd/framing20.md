# Gentle framing and visible area

**[Try the framing demo](https://pseudosavant.github.io/ps-web-tools/meet/benchmarks/hd/framing20.html)** with a simulated head position. Move and stay to see a slow pan. A short lean should leave the crop still. No camera, model download or sign-in is involved in the demo. The separate detector tests below ran on recorded webcam footage. The meeting application has no face tracking or new viewer messages in this release.

## Recommendation

Start with an optional, local horizontal adjustment on a single **cropped** camera tile. The viewer already has the entire stream. Moving the crop within that stream needs no additional encoding, zoom or communication. Keep **Show full frame** stationary and skip the detector when there is no hidden width. A physical camera cannot show what falls outside the sensor. Moving a full 16∶9 image inside a 16∶9 frame would require digital zoom, unused sensor area or borders. A 1.15× zoom discards about 24% of the input pixels.

The [tracker](framing20.js) follows the horizontal midpoint of two eye landmarks. It ignores gaze direction and does no identity matching. It filters the observed location with a 300 ms time constant. To start moving, the raw and filtered midpoints must stay at least 4% of source width to the same side of the crop center for 1.2 seconds. Motion eases toward the target, with a speed ceiling of 6% of source width per second. It settles within 0.8% of the target and holds on missing, ambiguous or stale observations. The [demo](framing20.html) and replay use the same controller.

On a synthetic 14% sideways step, the first motion came after 1.2 seconds and the crop came within two percentage points of the target after 3.83 seconds. A 0.8-second lean and 1% jitter caused zero pan. A live camera would add sampling and processing delay. Vertical framing, portrait orientation and adjusting zoom need separate tests.

This is a live, causal approximation of the idea behind [Google's AutoFlip](https://opensource.googleblog.com/2020/02/autoflip-open-source-framework-for.html). Video editing can fit a smooth path across a complete scene. A meeting cannot wait for future frames. [Google Meet's framing announcement](https://workspaceupdates.googleblog.com/2024/11/google-meet-automatic-framing-virtual-background-improvements.html) describes one initial adjustment without a virtual background and continuous framing when a replacement stays fixed. A single reframe action is also worth testing for users sensitive to motion.

## Eye detection

The [browser harness](framing20-detect.mjs) used [OpenCV YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) in Edge 159.0.4402.55 on the Ryzen 5 5500U. We used a single CPU thread in [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/deploy.html) with the GPU disabled. The 229,738-byte dynamic model emits three scales of face boxes and landmarks. The [OpenCV output convention](https://github.com/opencv/opencv/blob/4.x/modules/objdetect/src/face_detect.cpp) uses a combined face score. We applied a 0.75 threshold and suppressed overlapping proposals at 0.3 intersection over union.

We used all 14 [VCD clips](webcam.md) at 5 samples per second for ten seconds each, plus seven simulated pairs. Each pair combines two consecutive clips at half scale side by side with black padding. The paired clips deliberately stress small faces. Four widths gave 4,200 observations. Input heights preserve 16∶9 before bottom padding to a multiple of 32. The clips, model, runtime and raw detections stay outside the site.

| Width | Median / p95 ms | One face on solo, of 700 | Both on pair, of 350 | Eye difference, mean / p95 |
| ---: | ---: | ---: | ---: | ---: |
| 160 | 5.6 / 7.3 | 662 | 143 | 0.44% / 1.20% |
| 224 | 9.4 / 11.5 | 684 | 243 | 0.35% / 0.84% |
| 320 | 18.8 / 22.7 | 695 | 319 | 0.35% / 1.05% |
| 448 | 30.0 / 38.6 | 695 | 338 | Reference |

Eye difference is the absolute horizontal distance from the 448 detector in percent of source width. The comparison includes 662, 683 and 694 matching single detections. Larger detections are a proxy and can be wrong. There are no hand-labeled eye positions. The timings include resizing a 448 × 252 canvas, reading colors, packing input, running the model and decoding detections on solo frames. They exclude the initial video decode and downscale, six warmup calls per size per pair, real network playback and live GPU readback. The four sizes ran in alternating order. Elapsed time can vary with other work on the laptop.

## What the viewer sees

The [replay](framing20-score.mjs) drives a 30 fps crop using the 224 detector. We score the 695 samples with a single reference face. Offset measures horizontal eye displacement from center as a percentage of visible tile width. Travel is mean cumulative motion per ten-second clip in percent of original frame width. The largest step measures a single 30 fps update in the same units.

| Strategy on square tiles | Offset | Travel | Largest step | Clips with pan, of 14 |
| --- | ---: | ---: | ---: | ---: |
| Fixed | 9.92% | 0% | 0% | 0 |
| Immediate, 5 Hz | 0.69% | 27.32% | 15.31% | 14 |
| Short 0.4 s wait, 5 Hz | 3.89% | 8.06% | 0.33% | 11 |
| Gentle, 5 Hz | 5.30% | 5.76% | 0.20% | 9 |
| Gentle, 2.5 Hz | 5.33% | 5.76% | 0.20% | 9 |

Gentle follow at 5 Hz reduced mean offset by 47% relative to the fixed square tile and reduced travel by 79% relative to immediate centering. The fixed crop cut into the reference face box on 11 of 695 samples. Gentle follow avoided all 11. At 3∶2 the offset changed from 6.61% to 3.96%. With a hypothetical 1.15× zoom it changed from 6.42% to 4.09%. These are geometric scores. Actual viewer preferences remain untested.

A [mask-only check](framing20-mask.py) compared 42 aligned frames using the available offline RVM masks at 96 × 54. Source-width errors averaged 4.97% for fixed center, 4.41% for the whole silhouette's center of mass, 2.74% for its upper third and 0.33% for the 224 detector. The upper third's p95 error reached 9.74%. This shortcut would confuse arm movement and head movement. It also requires a mask when effects may be off.

## Avoiding the wrong person

A single low-resolution detection can miss a second person. On the seven paired clips, gentle 5 Hz tracking panned unexpectedly in four, two, one and zero clips at widths 160, 224, 320 and 448 respectively. Freezing when two faces are detected is insufficient.

We replayed 16 periodic policies with different timing offsets. A 160-pixel check every 400 ms with a 448-pixel check in its place every two seconds avoided pans in all 35 paired replays starting together. When a pair appeared after five seconds of steady single-face input, two of 35 replays still moved. Shortening the check period to 1.2 seconds avoided both failure modes in 21 replays each at an estimated 36.25 ms of work per second.

The next eight policies request the 448 check only if the smaller model sees exactly one face outside the dead zone. Repeat at most once per selected interval while displaced. A missing or multiple detection revokes permission to move. The second stress test changes a centered observation into the recorded pair at each of six different times from 2 to 7 seconds. The tests reuse the same seven pairs, so trials are correlated. The 448 confirmation also shares the scoring reference. These checks can overstate centering accuracy.

| Small width | Check interval | Estimated ms/s | Square offset | Pans, initial / 7 | Pans, later / 42 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 160 | 0.8 s | 23.17 | 5.17% | 0 | 0 |
| 160 | 1.2 s | 21.02 | 5.21% | 0 | 0 |
| 160 | 1.6 s | 19.67 | 5.17% | 0 | 0 |
| 160 | 2.0 s | 18.87 | 5.22% | 0 | 0 |
| 224 | 0.8 s | 34.09 | 5.31% | 0 | 0 |
| 224 | 1.2 s | 31.48 | 5.31% | 0 | 0 |
| 224 | 1.6 s | 30.07 | 5.33% | 1 | 1 |
| 224 | 2.0 s | 28.57 | 5.38% | 0 | 3 |

**Try 160 pixels with a 1.2-second confirmation interval next.** This keeps the interval no longer than the initial wait. The apparent advantage of 160 here partly reflects missed detections that stop panning. The work estimate sums sampled single-face timings. It omits switching between graph sizes and assumes the detector returns on time. It cannot predict battery use or call fps. Real group scenes and independent eye labels are needed before rollout.

The generic WASM file alone is 11,210,254 bytes uncompressed. For a shipping prototype, consider a smaller dedicated runtime or a compact [BlazeFace detector](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector). Measure the frame-copy cost and move inference into a worker with one pending sample at most. Reserve tracking for a single large tile, provide a one-click way to stop it, and honor reduced motion. Keep eye locations transient on the viewing device. Never include them in diagnostics or send them to peers.

## Can we skip hidden pixels?

The [viewer](../../app.js) requests off, thumbnail, normal or pinned video. The [sender](../../media.js) receives those preferences and a compact-camera hint. [Quality limits](../../video-quality.js) also account for connection and audience pressure. [Tile layout](../../call-view.js) and [cover or contain](../../stage.css) stay on the receiving side. [WebRTC encoding controls](https://www.w3.org/TR/webrtc/#rtcrtpencodingparameters) can scale a stream but do not report the receiving element's [CSS crop](https://www.w3.org/TR/css-images-3/#the-object-position).

For a 1920 × 1080 camera, the reachable savings below are horizontal pixel fractions. The [calculation](framing20.js) covers the union of all viewers with a single rectangle. The second estimate adds 48 pixels on each side before rounding outward to sixteenths. The last allows another half-second of travel at 6% per second. These margins illustrate sensitivity. They are not a validated filter radius or timing guarantee.

| Views | Ideal | With margin | With margin and motion |
| --- | ---: | ---: | ---: |
| All centered square | 43.75% | 37.5% | 25% |
| Centered square and 3∶2 | 15.63% | 0% | 0% |
| Square and a full view | 0% | 0% | 0% |
| Square centers at 40% and 60% | 23.75% | 12.5% | 12.5% |

These percentages apply only to work that can be restricted to a rectangle. The current segmentation graph needs global scene context. A full preview, unknown peer or full-frame switch removes the opportunity. A bounced request or new viewer can change demand between frames. Any future hint must expire quickly, apply only to an admitted peer, and remain advisory. Never expose untreated pixels outside a hinted crop. First test a fully protected lower-resolution frame everywhere, with extra detail only in a stable shared region. Avoid disclosing precise window sizes or face positions. Reducing the whole effect resolution when everyone requests thumbnails is a simpler first experiment.

## Reproduction

Start from `meet` with the [VCD setup](webcam.md#reproduction) under `$env:HD/round15/data`, FFmpeg, Node, a local Playwright package and Edge. Set `PLAYWRIGHT_PATH` and `CHROME_PATH` as in [the browser tests](receiver19.md#local-run). The optional mask comparison used OpenCV 4.13 and NumPy 2.4. Keep the lab outside the website. The harness verifies the model digest. Browser routes serve only local test assets. Local JSON contains detections from the benchmark recordings and must stay private.

~~~powershell
$env:LAB = "$env:HD/round20framing"
New-Item -ItemType Directory -Force -Path $env:LAB
Push-Location $env:LAB
npm.cmd install --no-save --ignore-scripts --no-package-lock onnxruntime-web@1.22.0
Invoke-WebRequest -Uri 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2026may.onnx' -OutFile 'detect.onnx'
Pop-Location
node --test benchmarks/hd/framing20.test.mjs
node benchmarks/hd/framing20-detect.mjs
node benchmarks/hd/framing20-score.mjs
python -B benchmarks/hd/framing20-mask.py
~~~
