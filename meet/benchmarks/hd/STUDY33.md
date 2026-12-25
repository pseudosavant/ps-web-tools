# Camera effects under sustained load

The largest saving came from avoiding an expensive fallback. Two other changes reduce work inside the existing WebGPU renderer. No new models or dependencies are needed.

* When a working packed 448 × 256 mask comes under load, the camera used to drop to a floating-point 384 × 224 graph. That smaller graph requested 11.80 MB of WebGPU buffers vs 4.04 MB for the packed graph. It also took substantially longer. The worker now reports whether packed inference actually produced a frame. This allows the controller to keep the faster 448 grid during overload. A smaller camera, a rejected shader or an unsupported device can still use the floating-point path.
* The automatic 720p setting permits a more expensive 640 × 384 model. That remains true when the user selects 720p. When 1080p temporarily falls back to 720p, the controller now keeps the usual 1080p mask ceiling of 512 × 288. This leaves room to recover without compiling a larger model during a slowdown.
* Each decoder invocation produces two adjacent pixels. On the Small graph we schedule them linearly where that uses fewer groups of 64 threads. This preserves the order of the integer sums. The XL layout is unchanged.
* Replacement now uses the same test as blur for four fully opaque or transparent neighboring mask samples. Where all four are transparent, the shader can draw the background directly. Where all four are opaque, it can skip the background. Mixed coverage still uses the original color guidance, refinement and blending.

## Full calls

Each run used two visible Edge pages on this laptop, a recorded 1080p30 input, a sender preview and hardware H.264. Capture, processing, encoding, decoding and presentation competed for the same resources. The sender used the automatic camera path with auto contrast and white balance. A second input added noise to the same video and enabled grain reduction. The replacement case used the test gradient.

We measured 24 local calls for four minutes each. Each setting had two calls per version with opposite viewing orders. The viewer alternated between a 1920-pixel and a 480-pixel presentation. Each run contributed eight 30-second windows after settling. This totals 96 minutes of measured playback. The [call summaries](measurements/camera33.csv) include changes in mask and output size. The [192 windows](measurements/playback33.csv) include frame counts and latency.

Each cell gives 0.14.0 followed by the new version. Delay is the average of the windows' median estimated capture-to-display times. CPU is process CPU time per displayed frame across the two pages and supporting browser processes.

| Output ceiling and setting | Sent fps | Displayed fps | Delay in ms | CPU ms per frame |
| --- | ---: | ---: | ---: | ---: |
| 1080p Low blur | 28.42 → 29.89 | 26.90 → 29.52 | 201 → 107 | 64.57 → 55.68 |
| 1080p Low blur with grain reduction | 28.77 → 29.91 | 27.18 → 27.80 | 144 → 100 | 56.46 → 57.62 |
| 1080p replacement | 28.63 → 29.76 | 26.70 → 28.37 | 132 → 105 | 63.18 → 59.68 |
| 720p Low blur | 29.85 → 29.81 | 29.15 → 28.82 | 73 → 77 | 37.87 → 40.15 |
| 720p Low blur, repeat | 29.89 → 29.84 | 28.72 → 29.01 | 65 → 68 | 34.75 → 34.36 |
| 720p Low blur with grain reduction | 29.65 → 29.82 | 28.30 → 29.15 | 101 → 73 | 43.36 → 38.70 |

**1080p was more stable.** Across the six original 1080p calls, the model grid changed 38 times and the output resolution changed 24 times. The six new calls had zero changes after settling. Every measured receiver frame callback in those new runs reported 1080p. On the noisy input the earlier version averaged 23% at 1080p. This helps explain why the new version used slightly more CPU for that case. The browser also dropped more frames at the video element, 1,018 of 14,364 compared with 749 of 13,797. It still showed more frames per second because more arrived. Neither set reported RTP frame drops or packet loss.

**Default 720p Low blur was effectively tied.** We repeated it because the first comparison lost 0.33 displayed fps. The repeat gained 0.29 fps. Across the two sets the new version averaged 0.02 fewer displayed fps, with about 4 ms more estimated delay. The test with grain reduction improved. These short series do not establish a general 720p speedup.

These tests measure local playback. They used no physical webcam, public relay, second computer or synchronized audio. Extra host activity and shared GPU scheduling can affect the numbers. The Windows package power counter includes other tasks and stayed near 10.8 W in this workload. We cannot infer battery life or promise sustained 1080p30 on another system.

## Renderer timing

The tests used Edge 159.0.4402.78 on a Windows laptop with a Ryzen 5 5500U and integrated Radeon graphics. The control was [0.14.0](https://github.com/pseudosavant/ps-web-tools/commit/f6e5c66f550df7275a05fa0d22f69b05d5628439). We alternated the order of each pair, used the same 1080p I420 inputs, fixed the color correction on both sides and waited for the GPU at the end of each batch. The table shows median milliseconds per frame. Percent saved is the median of the individual paired percentages. Camera capture, WebRTC, encoding and receiver display are outside these timings.

| Case | Mask | Before | After | Saved | Faster pairs |
| --- | --- | ---: | ---: | ---: | ---: |
| Overload, Low blur | 384 to 448 | 13.14 | 5.02 | 61.3% | 40 / 40 |
| Overload, Low blur and grain reduction | 384 to 448 | 14.04 | 5.54 | 59.1% | 40 / 40 |
| Low blur, repeat | 448 | 5.05 | 4.96 | 1.9% | 63 / 100 |
| Low blur, repeat | 512 | 5.77 | 5.69 | 2.2% | 71 / 100 |
| Low blur, repeat | 640 | 7.97 | 7.78 | 1.5% | 63 / 100 |
| Replacement | 448 | 5.09 | 4.59 | 9.9% | 40 / 40 |
| Replacement | 512 | 5.90 | 5.60 | 6.1% | 34 / 40 |
| Replacement | 640 | 7.83 | 7.34 | 4.5% | 27 / 40 |

Fixed-grid blur gains were small. In the first 40 pairs the 640 run went the other way, with a 2.3% slowdown. The repeat used 100 pairs on each grid. With grain reduction on the noisy input, replacement saved 5.5% to 7.4% and Low blur saved 0.7% to 2.0%. The two overload rows compare different choices of model grid. Their savings apply only when the earlier version would have fallen back. Buffer counts include requests observed by the instrumented device and exclude textures and driver overhead.

See the [timing summary](measurements/gpu33.csv), [860 batch pairs](measurements/pairs33.csv) and [per-pass timestamps](measurements/passes33.csv). In earlier experiments, packing several interpolations into one invocation, preloading activations, using half precision for the peak reduction, and sharing output storage produced inconsistent or slower timings. Reusing the downsampling buffer for final opacity saved space but was faster in only 26 of 66 pairs. We kept the separate buffer.

## Image checks

At the same grid size all 432 [scene and orientation comparisons](measurements/parity33.csv) matched exactly in raw model output and final color channels. The checks included Low and Very low blur, replacement, optional grain reduction, video frames and bitmaps. The 156 same-grid I420 frame checks in the timing runs also matched.

Holding 448 instead of switching to 384 **can change the picture**. We compared the two existing models at identical 1280 × 720 output pixels and a 720 × 1280 center crop. This included all 48 available frames of each of 12 labeled [VRM-10K composites](STUDY18.md). We used the final guided opacity, quantized to eight bits. Mean absolute error is in percentage points. Edges have reference opacity between 5% and 95%. Moving pixels change by more than ten points from the previous frame.

| Layout | Mask | All pixels | Edges | Moving pixels |
| --- | --- | ---: | ---: | ---: |
| Landscape | 384 | 3.36 | 33.62 | 28.44 |
| Landscape | 448 | 3.96 | 31.21 | 25.08 |
| Portrait crop | 384 | 3.88 | 29.00 | 26.85 |
| Portrait crop | 448 | 3.71 | 26.61 | 24.81 |

Moving-pixel error went down in 23 of 24 [scene and layout pairs](measurements/opacity33.csv). Overall landscape error increased, especially on scene 115, where it rose by 5.73 points. This is a tradeoff. The comparison uses two existing grids and a limited set of labeled clips. A synthetic crop does not represent every portrait camera. There is no guarantee of correct separation on an individual frame.

## Reproduce

Run in `meet` with Node, Playwright, a hardware WebGPU browser and a full checkout containing the control revision. Use the [local fixture setup](STUDY27.md) and the [holdout preparation](STUDY18.md). Set `CHROME_PATH`, `PLAYWRIGHT_PATH` and `HD` as needed. The benchmark routes requests locally and uses no camera permission on a real device. Use a fresh terminal environment for each group of commands.

### Calls

Set `TEST_CAMERA` to the 1080p30 Y4M file, `RECEIVER19=adaptive`, `HEIGHT19=1080` or `720`, `BLUR19=low`, `WINDOWS19=2`, `WINDOW19_MS=30000`, `DECODER22=1`, `ENERGY21=1` and `PLAYOUT26=auto,auto,auto,auto`. The package energy counter is specific to supported Windows hardware.

Run `node benchmarks/hd/call21.mjs release+hardware+seed2200+auto+color24`. Append `+noise` for the noise-added recording with grain reduction, or `+replace33` for the built-in test gradient. Append `+before33` for the control. Set `REVERSE19=1` to start with the smaller receiver. A full trial has eight 30-second measurement windows plus setup and settling.

### Renderer

Use `STUDY33=1`, `YUV21=1`, `NFRAMES=10`, `ROUNDS=40`, `BATCH=10` and `TEST_CAMERA` as above. Run `node benchmarks/hd/gpu21.mjs compare 448,512,640 release` with `LEVEL=low` and then `LEVEL=replace`. Repeat in reverse grid order on the noisy source with `GRAIN33=1`. For the longer Low blur repeat use the ordinary input, `ROUNDS=100`, `NFRAMES=12` and grid order `640,512,448`.

For the overload pair use `FALLBACK33=1`, `LEVEL=low`, `NFRAMES=8`, `BATCH=8`, `ROUNDS=40` and run `node benchmarks/hd/gpu21.mjs compare 448 release`. For timestamps clear `FALLBACK33`, use the ordinary source, `NFRAMES=6`, `BATCH=6`, `ROUNDS=16` and run `node benchmarks/hd/gpu21.mjs profile 384,448,512,640 release`.

### Image comparisons

For parity set `STUDY33=1`, `LABELS21=1`, `SCENES21=111,112,114,115,127,137,139,141,144,154,156,13`, `OUTPUT_HEIGHT=720`, `NFRAMES=3`. Run `node benchmarks/hd/gpu21.mjs quality 448,512,640 release` for each row.

| LEVEL | FIRST27 | PORTRAIT | GRAIN33 | VIDEO21 |
| --- | ---: | ---: | ---: | ---: |
| replace | 12 | 0 | 0 | 1 |
| low | 18 | 0 | 1 | 0 |
| replace | 24 | 1 | 1 | 0 |
| very-low | 30 | 1 | 0 | 1 |

For opacity use `NFRAMES=48`, `FIRST27=0` and run `node benchmarks/hd/masks33.mjs` with `PORTRAIT=0`, then `PORTRAIT=1`. This reads both original model grids from the control revision. The parity check above covers the new kernels.

Run `npm run test:shaders`, `npm run test:grain` and `npm run test:background` for the WebGL 2 and WebGPU pictures, synthetic noise and preview tests.
