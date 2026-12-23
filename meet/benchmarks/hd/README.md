# Room to Meet background experiments

See the [0.4.0 study](STUDY22.md) for encoder choice, optional framing and the latest WebGPU XL tests. See the [0.3.0 study](STUDY21.md) for GPU memory, direct video import, call performance and power use. Try [camera grain reduction](noise21.html) and [gentle framing](framing21.html) without camera access. See [square-tile feedback](region21.md) for the crop experiment. The [0.2.0 study](STUDY20.md) covers background flicker, moving edges, framing and earlier playback tests. The [beta 19 study](STUDY19.md) describes the optional packed WebGPU XL renderer.

See the [beta 18 study](STUDY18.md) for the faster WebGPU and WebGL paths, motion tests on unseen clips, packed XL and sustained receiver playback. Use its [setup instructions](STUDY18.md#reproducing-the-results) before running the individual experiment recipes.

The [beta 17 study](STUDY17.md) for camera-resolution correction, motion on independent 1080p clips, WebGPU buffer savings and receiver frame rates. The [beta 16 study](STUDY16.md) covers encoder training, learned uncertainty, alternating XL and smaller models, packed integer kernels and 1080p playback. The [beta 15 study](MULTI.md) covers multiresolution masks, training on webcam recordings, faster blur and 1080p calls. The [beta 14 study](VIDEO.md) covers startup times, video training and smaller decoders. The [beta 13 study](ACCELERATION.md) covers GPU acceleration and a 16-scene motion evaluation on integrated Radeon graphics.

[Beta 12 video segmentation](MOVEMENT.md) covers the previous eight-scene comparisons, [recurrent models](temporal.md) and [quantization results](quant.md). Earlier studies below refer to their original builds.

The [follow-up study](NEXT.md) evaluates deeper distillation, smaller networks, shader changes and actual human motion against 40 fresh portraits and four labeled video sequences.

See the [beta 11 distillation results](DISTILLATION.md) for the nine offline student models, independent test photos and receiver timing comparisons.

December 21, 2026 · Beta 10 at `ccacb24` · Windows · Edge 159.0.4402.55 · AMD Radeon Graphics 164C · ANGLE D3D11 · WebGL 2

These historical results use the beta 10 app from the [original experiment commit](https://github.com/pseudosavant/ps-web-tools/tree/7175081/meet). In beta 11, `live720` and `live1080` run the shipping camera pipeline with adaptive resolution. Check `minHeight` as well as the final resolution. For live tests `beta` and `canvas` now exercise the current release with the mask dimensions fixed. The isolated image comparisons keep their original reference shader.

These are isolated experiments. The app never imports this directory. The runner intercepts local page requests, blocks service workers and uses a file as a fake camera. Its WebRTC peers use separate browser contexts on the same computer, with no discovery relays or ICE servers. No portraits, clips or XL weights are included. The small student parameter files in this directory are only used by the research runner.

**Recommendation.** Start with the enhanced 720p path when effects are enabled. Keep Small running every frame and apply the learned edge correction and standard linear blur. Offer 1080p as an opt-in ceiling for large tiles. Fall back to 720p on sustained missed deadlines, encoding pressure or receiver frame loss. Recover slowly after conditions improve. Preserve the existing renderer on browsers without the required frame APIs, and keep the camera paused if the selected protection fails.

Before shipping, test real cameras, motion, long calls, mobile power use and the WebGPU equivalent. Validate on a broader set of people and scenes. A useful next model experiment is to train a small network on video using both labeled edges and the more precise XL predictions. Penalize background mistakenly kept sharp as well as unstable outlines. Keep training offline.

## What reached the receiver

The primary test used a 1920 × 1080 input at 30 fps with a moving crop of a photograph. Low blur ran alongside a local preview and one remote WebRTC receiver. The sender used the normal desktop profile, with a 3.5 Mbps ceiling, a 30 fps cap and a preference for keeping resolution. Edge selected libvpx. Each row shows the median of three runs after two seconds of warmup. Two runs lasted 6.5 seconds in opposite orders. A third lasted eight seconds in a different order.

| Pipeline | Output | Decoded fps | Decoded range | Displayed fps |
| --- | ---: | ---: | ---: | ---: |
| Unprocessed camera | 1080p | 29.96 | 29.95 to 30.09 | 29.96 |
| Beta WebGL | 720p | 25.48 | 23.82 to 27.65 | 25.48 |
| Beta with raised output cap | 1080p | 25.81 | 23.04 to 26.10 | 25.81 |
| Direct input and bitmap output | 720p | 29.96 | 29.22 to 30.10 | 28.97 |
| Direct input and bitmap output | 1080p | 25.35 | 18.90 to 26.88 | 24.48 |
| Same path with learned edges and linear blur | 720p | 29.84 | 29.19 to 29.90 | 29.03 |
| Same path with learned edges and linear blur | 1080p | 26.97 | 21.34 to 29.04 | 24.60 |

Decoded fps comes from the receiver's inbound RTP frame counter. Displayed fps uses the change in total video frames minus dropped frames. Frame callbacks also sample receiver height. Every primary trial retained the intended resolution. Small excursions over 30 come from counting discrete frames over short intervals. The browser can miss display deadlines after decoding a frame. Neither metric measures glass-to-glass latency.

The beta cases exercise the shipping camera effect with WebGL and Small fixed at 448 × 256. The 1080p control changes the desktop cap in memory. Real calls can choose WebGPU and adapt the model size. The prototypes use one frame in flight, the latest available camera frame and a worker. At 720p the worker scales the input down before inference. At 1080p it uploads the original frame. The fastest 720p path transfers a finished bitmap to a bitmap renderer and requests one canvas capture per output.

### Longer speaking clip

These checks used a loop of a speaking person in separate 30-second calls. They kept the learned edge correction and linear blur on. The 1080p H.264 run used the AMD hardware encoder. The other two used libvpx.

| Output and codec | Processed fps | Decoded fps | Displayed fps |
| --- | ---: | ---: | ---: |
| 720p VP8 | 30.00 | 29.86 | 29.59 |
| 1080p VP8 | 28.20 | 25.82 | 24.72 |
| 1080p H.264 | 28.47 | 26.86 | 25.56 |

A nine-second 1080p run on the moving photograph with hardware H.264 reached 30.08 decoded and 29.64 displayed fps. This was a peak. A separate 8.2-second 1080p VP8 run dipped to 17.04 decoded and 14.60 displayed fps. Both are exploratory runs outside the three primary trials. Repeating the same 720p VP8 control in a later group of size tests gave 27.16 decoded fps. Device load and scheduling matter. Test extended calls on more devices before making codec or resolution decisions.

Transferring the canvas itself to the worker yielded 20.08 decoded fps with VP8 and 26.47 with H.264 at 1080p in ten-second trials. Automatic bitmap capture reached 29.18 decoded fps on the moving photo with VP8, and 24.53 fps on the speaking clip with H.264. These checks give little reason to change the capture method or force a codec across devices.

## Six experiments

The local preview figures below are short screening runs of 4.2 seconds each, with 1.1 seconds of warmup. They help identify candidates for the call tests. Small differences near 30 fps are inconclusive.

1. **Preserve the foreground at 1080p.** The original rendering path produced 20.47 fps at 720p and 28.33 at 1080p in the local preview. The repeated call measurements above were much closer. Across six development photos, raising only the output cap reduced average opaque foreground RGB error from 2.148 to 0.017 on a 0 to 255 scale. Outline error changed little, from 7.46% to 7.39%. A sharper face and a more accurate mask require different work.
2. **Track the mask through motion.** Running the learned flow head every frame produced 29.28 fps versus 29.52 for the same direct path without flow. Fast-motion outline error moved from 7.01% to 6.97%. Skipping alternate inferences gave 29.04 fps and raised fast-motion jitter from 3.79% to 5.48%. The lightweight block matcher with learned edges delivered 28.03 decoded fps at 1080p in one call, with 15 new masks per second. It also had 5.48% fast-motion jitter at 720p.
3. **Move camera frames directly.** A track processor feeding a worker and a video track generator produced 29.52 fps at 720p and 25.39 at 1080p. Returning a transferable bitmap reached 29.99 fps in the local 1080p preview. The 720p call benefit held up. The 1080p call results varied. Moving the frames changed pacing, capture and copying together. The still-image mask changed by less than 0.001 percentage point. A separate attempt to wrap the returned bitmap in a new VideoFrame failed in this browser and was dropped.
4. **Refine uncertain edges.** A sharp mask plus a softened local guide reduced six-photo outline error from 7.46% to 7.08% at 29.52 fps. A small trained correction brought it to 6.47% at 28.96 fps. Fast-motion jitter fell to 2.95% with the learned correction alone. Combining the hand-tuned guide, flow and linear blur gave 28.52 fps at 720p and 20.71 at 1080p.
5. **Run Longpipe XL less often.** Full XL reached 22.61 fps locally. Every third mask with learned flow reached 24.28. Motion-triggered XL reached 27.38 fps with 7.38 fresh masks per second. On translated photos its fast-motion outline error rose from 5.10% for full XL to 7.95%. A fixed three-frame interval gave 9.38%. Reusing the same mask without flow gave 25.38%. Adaptive block matching gave 7.07% with more jitter than full XL. XL with learned detail every frame decoded at 15.40 fps at 720p and 12.07 at 1080p in single call trials.
6. **Vary blur radius and accumulate light in linear color.** The standard version reached 29.47 fps. A finer version that decodes each sample before interpolation reached 28.33. Low blur retained a roughly five-pixel background spread at 720p. At half opacity the spread narrowed from 5.03 to 3.74 pixels. Four-pixel black and white stripes should average 0.5 in linear light. The beta measured 0.214, both prototypes 0.500. One-pixel stripes required fine sampling to reach 0.503, versus 0.212 for the standard version. The standard and fine versions reduced six-photo background RGB error from 1.56 to 0.91 and 0.85.

## Independent image check

The [P3M-500-NP mirror](https://huggingface.co/datasets/nobg/P3M-10K) supplied photographs and labeled opacity maps from the [P3M project](https://github.com/JizhiziLi/P3M). We used rows 0 to 5 to fit a small network, 6 to 11 during development and 12 to 29 for a separate check. These are exploratory subsets of one dataset. Do not compare these numbers to published benchmark scores.

The edge network learns a correction to Longpipe's guided mask using local color and opacity evidence. It has eight inputs, eight hidden units and 80 coefficients. The trainer used 33,516 uncertain pixels. The shader applies a bounded correction only where opacity lies between 2% and 98%. It cannot restore a missing object that Longpipe classified confidently as background.

| 18 additional photos | Outline error | Foreground RGB | Outline RGB | Background RGB |
| --- | ---: | ---: | ---: | ---: |
| Beta at 720p | 10.03% | 2.312 | 4.378 | 1.887 |
| Hand-tuned guide at 720p | 9.69% | 2.311 | 4.301 | 1.887 |
| Learned edges and linear blur at 720p | 9.02% | 2.312 | 4.078 | 1.106 |
| Learned edges and linear blur at 1080p | 9.17% | 0.069 | 2.946 | 0.672 |
| XL at 720p | 5.80% | 2.306 | 3.717 | 1.808 |
| XL with learned edges and linear blur at 720p | 5.13% | 2.307 | 3.412 | 1.072 |

The enhanced Small mask improved 18 of 18 photos at 720p and 16 of 18 at 1080p. At 720p, two difficult photos still had more than 20% outline error. Average improvement can hide a visibly bad individual frame.

### Changing the network input

Changing the dimensions fed into the model also changed what it recognized. Each row below uses 720p output with learned edges and linear blur. The first five rates come from a single 8.2-second call each. Full XL used the 7.2-second trial. Excess opacity measures how much of the labeled background interior the mask kept as foreground on average. A higher value means more background may remain visible. It does not measure disclosure risk.

| Model and input | Decoded fps | Outline error | Excess opacity |
| --- | ---: | ---: | ---: |
| Small 448 × 256 | 27.16 | 9.02% | 0.255% |
| Small 512 × 288 | 28.99 | 8.23% | 1.208% |
| Small 640 × 384 | 29.36 | 6.90% | 1.509% |
| XL 640 × 384 | 28.27 | 18.23% | 0.267% |
| XL 832 × 512 | 26.80 | 8.35% | 0.043% |
| XL 1280 × 768 | 15.40 | 5.13% | 0.004% |

The larger Small input deserves more investigation. In particular, check whole scenes for missed background regions before selecting it on the strength of its outlines. Shrinking XL to the same dimensions caused large errors on several subjects. These short timings cannot rank the Small input sizes reliably.

Quality measurements use the lab renderer before compression, with history reset per still. Each output is resampled to a common grid capped at 1080 × 1920 or its landscape equivalent. Outline error is the mean absolute opacity difference in an 18-pixel radius around the labeled 50% boundary. Each photo has equal weight. Fully opaque interiors are compared to the original RGB. Outline and background colors are compared to a full-resolution linear-light reference blur using the labeled mask. This proxy favors linear light. It cannot establish viewer preference or parity with Google Meet.

The motion test translates three labeled photos by 4 or 16 pixels per step. It compares the overlapping portion of successive frames after undoing the translation. Jitter means average absolute change in aligned opacity near the boundary. All motion cases use 720p input and output, including the mask settings from `quickHD`. This covers movement across a scene. Fast hand gestures, occlusions and head turns deserve separate labeled video tests.

## Reproduce

Run from `meet` with recent Node, Playwright and a Chromium browser with hardware WebGL 2, a track processor and a video track generator. Set `PLAYWRIGHT_PATH` to the installed package directory if it is outside the module search path. Set `CHROME_PATH` for a specific browser. The runner prints the renderer and browser version. Software rendering will change these results.

Set `FIXTURES_ROOT` to a local directory containing images, opacity maps and a UTF-8 `manifest.json` array. Each entry has the shape below. The trainer expects the first six rows in order. For isolated validation, use a separate directory containing only rows 12 through 29. Use the same indexed split and image pairs for comparisons. The tests used the JPEG image and mask previews from the dataset server.

```json
{"sourceRow":6,"image":"p3m-6.jpg","alpha":"p3m-6-alpha.jpg","width":1920,"height":1080}
```

For XL cases set `XL_WEIGHTS` to a local copy of [Longpipe XL 0.0.5](https://cdn.longpipe.dev/models/v/0.0.5/model_xl.f16.bin). The runner checks the SHA-256 digest. Small and its flow weights are already in the app. The flow implementation uses Longpipe's layer layout and tensor operations under the [Longpipe license](../../vendor/background-effects/longpipe/LICENSE).

Set `TEST_CAMERA` to an unused absolute path ending in `.y4m` and create the camera file with FFmpeg. Use a different path for each clip.

```powershell
ffmpeg -loglevel error -nostdin -n -loop 1 -framerate 30 -i "$env:FIXTURES_ROOT/p3m-6.jpg" -vf "scale=2000:1126,crop=1920:1080:x='40+38*sin(n*PI/24)':y='22+18*cos(n*PI/24)',setsar=1,format=yuv420p" -t 1.6 -f yuv4mpegpipe "$env:TEST_CAMERA"

$env:SUITE = 'call'
$env:OUTPUT = 'bitmap'
$env:DURATION_MS = '6500'
$env:RUNS = '2'
$env:CASES = 'raw,beta,canvas,bitmap,bitmapHD,detailed,detailedHD'
npm run --silent bench:hd

$env:DURATION_MS = '8000'
$env:RUNS = '1'
$env:CASES = 'detailed,bitmapHD,canvas,bitmap,detailedHD,beta,raw'
npm run --silent bench:hd
```

For a speaking subject set `CAMERA_CLIP` to the local [Raw Video recording](https://commons.wikimedia.org/wiki/File:Raw_Video.webm). The source is 848 × 480. Scaling it to 1080p exercises motion and encoding without supplying native 1080p facial detail.

```powershell
ffmpeg -v error -nostdin -n -ss 12 -i "$env:CAMERA_CLIP" -an -t 3 -vf "scale=1920:1080:flags=bicubic,fps=30,setsar=1,format=yuv420p" -f yuv4mpegpipe "$env:TEST_CAMERA"
$env:DURATION_MS = '30000'
$env:CASES = 'detailedHD,h264HD,detailed'
npm run --silent bench:hd
```

Each command emits one JSON line per case after a browser metadata line. The optics suite generates its own pattern. Set `SAMPLES_DIR` to an existing private directory only when saving image crops from rows 6, 7, 9 and 11. Training prints coefficients and leaves the shader unchanged. Additional cases are listed in [run.mjs](run.mjs). For the input-size comparison use `small512,xl640,xl832,small640,detailed` in the call and quality suites with bitmap output.

```powershell
$env:RUNS = '1'
$env:OUTPUT = 'bitmap'
$env:SUITE = 'quality'
$env:CASES = 'beta,edge,detailed,detailedHD,xl,detailXL'
npm run --silent bench:hd

$env:SUITE = 'motion'
$env:CASES = 'direct,motion,skip,learned,xl,hold,sparse,adaptive,blocks,quickHD'
npm run --silent bench:hd

$env:SUITE = 'optics'
$env:CASES = 'direct,lens,lensFine'
npm run --silent bench:hd

$env:SUITE = 'play'
$env:OUTPUT = 'generator'
$env:DURATION_MS = '4200'
$env:CASES = 'beta,canvas,direct,hd,bitmapHD,lightHD,motion,skip,edge,lens,lensFine,learned,xl,sparse,adaptive,compactHD,detailedHD,detailed,combined,combinedHD'
npm run --silent bench:hd

node benchmarks/hd/train-detail.mjs
```
