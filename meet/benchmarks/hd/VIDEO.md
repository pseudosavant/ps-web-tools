# Video training, a smaller HD decoder and faster effect startup

Room to Meet · December 21, 2026

These tests ran on a Ryzen 5 5500U laptop with integrated Radeon graphics, device 164C, AMD driver 31.0.21923.11000 and Edge 159.0.4402.55. The [beta 13 study](ACCELERATION.md) explains the starting point. Mask dimensions describe the network input. The image delivered to the receiver can be larger.

**Release decision.** Beta 14 accelerates effect startup and keeps the existing model choices. A faster compact decoder came close to full XL on moving edges but retained too much background on harder scenes. No video-trained weights or source footage are distributed. The unlisted app does not import the benchmark code.

## How close are the smaller models?

The [decoder study](compact.md) screened eleven ways of shrinking the learned decoder. It uses a frozen Small encoder. We removed correlated channels, refit the remaining weights and trained replacements against XL, the earlier HD model and human labels. The Lean decoder goes from 184,528 to 112,640 parameters. Its decoder and output head need 216.8 million multiply-accumulates at 640 × 384, down from 326.6 million. This excludes the cost of the encoder.

The [real motion study](real-motion.md) trained eight recurrent corrections on 95,232 tracks from 31 clips. It also compared 16 fixed blends and 16 blends that respond to movement. The decoder and the temporal correction were trained separately. A change in one can affect whether the other helps. We therefore ran both together in the browser. These experiments never access an actual meeting or a personal camera.

The [raw scores](measurements/video14-scenes.csv) and [group means](measurements/video14.csv) use a 12-pixel band at 720p. Lower is better in every error column. Fast is absolute opacity error at edges where reference opacity changed by at least 64/255. Stable measures residual changes where the reference changed by at most 2/255. All are percentage points of opacity. Each scene has equal weight. Excess measures unwanted opacity on background and Missing measures lost opacity on foreground. Both exclude the boundary band. These scores compare masks to reference labels. They do not measure how much detail a viewer could read through blur.

### All 22 scenes

Only four models ran on every clip. These means give the same weight to each of the 22 scenes across 560 frames. HD 640 is the current full-width HD decoder at a fixed mask size. Lean uses eight-bit quantization-aware training unless otherwise marked. Rapid is a video-trained replacement for the standard temporal correction. XL 1280 is the full XL reference.

| Mask | Outline | Fast | Stable | Whole frame | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD 640 | 9.541 | 18.472 | 2.220 | 3.099 | 2.098 | 3.799 |
| Lean 768 | 9.733 | 18.410 | 1.924 | 3.965 | 3.091 | 3.526 |
| Lean 768 + Rapid | 9.686 | 18.411 | 1.922 | 3.959 | 3.079 | 3.547 |
| XL 1280 | 8.178 | 17.815 | 1.702 | 2.184 | 1.366 | 2.080 |

At 768, Lean reduced stable-edge flicker by 13.3% relative to HD 640. It retained 47% more background and lost 7% less foreground. Its motion error was 0.60 points above XL. Its whole-frame error was 1.78 points above XL. Adding Rapid made little difference to those results. A small error on moving edges alone does not establish comparable mask quality.

### Original eight clips

These are the same 240 frames as in beta 13. The Small, HD and XL reference measurements in this section come from that run. All other rows use new measurements. Neck uses eight-bit post-training quantization. Blended Rapid mixes 75% Rapid with 25% Detail.

| Mask | Outline | Fast | Stable | Whole frame | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD 640, 8-bit PTQ | 6.019 | 13.434 | 2.479 | 1.125 | 0.616 | 0.899 |
| HD 640 | 6.001 | 13.399 | 2.475 | 1.120 | 0.610 | 0.905 |
| HD 640 + Rapid | 6.041 | 13.503 | 2.495 | 1.123 | 0.607 | 0.913 |
| Small 448 | 8.255 | 16.548 | 3.016 | 1.289 | 0.624 | 1.041 |
| Lean 640, float | 6.441 | 13.453 | 2.263 | 0.945 | 0.542 | 0.339 |
| Lean 640 | 6.244 | 13.242 | 2.189 | 0.992 | 0.643 | 0.237 |
| Lean 704 | 5.671 | 12.403 | 1.973 | 1.042 | 0.782 | 0.143 |
| Lean 704 + Rapid | 5.677 | 12.463 | 1.986 | 1.040 | 0.777 | 0.154 |
| Lean 704 + blended Rapid | 5.689 | 12.607 | 1.962 | 1.036 | 0.772 | 0.150 |
| Neck 704 | 5.458 | 12.217 | 2.265 | 1.217 | 0.925 | 0.464 |
| Lean 768 | 5.378 | 11.658 | 1.847 | 1.118 | 0.909 | 0.167 |
| Lean 768 + Rapid | 5.394 | 11.736 | 1.856 | 1.115 | 0.901 | 0.178 |
| XL 1024 | 5.497 | 12.301 | 2.033 | 1.043 | 0.754 | 0.451 |
| XL 1280 | 4.675 | 11.185 | 1.676 | 1.069 | 0.940 | 0.099 |

On this first group Lean 768 closed 79% of the fast-motion error gap and 47% of the outline error gap between HD 640 and XL 1280. It improved fast motion over HD in six of eight clips. It also edged out XL 1024 on the three boundary scores. Its excess background error was higher than XL 1024.

The Tiny model cut arithmetic further but gave up too much quality. On the first four clips alone, 640 Tiny scored 10.394 outline and 19.556 fast compared with 6.483 and 12.523 for beta 13 HD. Doubling the recurrent hidden width also failed to improve fast motion on those four clips. Several new fits reduced flicker by holding on to old information too long.

## Independent comparison

We reserved six clips with 12 previously unused foreground IDs before fitting. Each has 32 consecutive frames. The people were recorded in motion and composited onto different backgrounds. The [VRM-10K](https://huggingface.co/datasets/xsourse/VRM-10K) data was used for local noncommercial research. This is a separate set from the 16 clips in the previous report. The new clips are from the same source collection as the training clips. These results cannot establish generalization to every camera or room.

| Mask | Outline | Fast | Stable | Whole frame | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD 640 | 12.292 | 23.828 | 1.644 | 5.010 | 3.930 | 5.817 |
| HD 640 + Rapid | 12.203 | 23.784 | 1.631 | 5.000 | 3.916 | 5.829 |
| Lean 640 | 14.477 | 25.398 | 1.928 | 5.970 | 3.572 | 8.047 |
| Lean 704 | 12.992 | 24.294 | 1.814 | 5.224 | 3.860 | 6.473 |
| Lean 704 + Rapid | 12.796 | 24.053 | 1.824 | 5.206 | 3.841 | 6.493 |
| Neck 704 | 11.739 | 23.614 | 1.796 | 5.268 | 5.391 | 5.061 |
| Lean 768 | 13.130 | 24.211 | 1.754 | 6.031 | 4.943 | 6.942 |
| Lean 768 + Rapid | 12.934 | 24.047 | 1.758 | 6.014 | 4.926 | 6.964 |
| XL 1024 | 11.590 | 25.056 | 1.277 | 2.926 | 1.090 | 4.934 |
| XL 1280 | 11.669 | 24.388 | 1.276 | 3.291 | 1.589 | 4.948 |

Rapid improved Lean 768 outline error on all six clips. The change was small and did not overcome HD 640. On HD 640, Rapid cut fast error from 23.830 to 23.112 on sampled validation tracks. On these full clips the difference was only 0.044 points. On the original eight clips the direction reversed. The fixed blends also failed to consistently outperform the starting model in the browser.

### Eight more scenes from beta 13

This comparison uses the first 16 consecutive frames per scene, 128 frames total. Models start each clip with an empty history. Four clips have multiple annotated foregrounds. The CSV calls this group `overlap`.

| Mask | Outline | Fast | Stable | Whole frame | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD 640 | 11.019 | 19.526 | 2.396 | 3.644 | 2.212 | 5.180 |
| Lean 768 | 11.541 | 20.812 | 2.128 | 5.263 | 3.885 | 4.322 |
| Lean 768 + Rapid | 11.541 | 20.858 | 2.113 | 5.262 | 3.872 | 4.352 |
| XL 1280 | 9.062 | 19.515 | 2.048 | 2.470 | 1.625 | 1.910 |

On this group, Lean 768 beat HD 640 on fast movement in just two of eight clips. Full XL did best on every group mean. The difference in retained background was much larger here than on the original clips.

### What went wrong

After seeing the results, we compared the 15 clips with one annotated foreground layer and seven with multiple layers. The [group means](measurements/video14.csv) label them `single` and `multiple`. This is exploratory. Layer count is not a count of all visible people.

* In the single-layer group, Lean 768 lost less foreground than HD 640 (0.68 vs 1.70) but retained more background (3.48 vs 1.78). In new clip 35 a second person moves in the background and the label excludes them. With Rapid, Lean retained 16.50 points of excess opacity in that clip. HD retained 10.25 and XL retained 0.02.
* In multi-layer clips, Lean 768 and XL had similar outline error (14.85 vs 14.82), but Lean lost more foreground (9.63 vs 6.21). Clip 32 composites four foregrounds with hard crop boundaries. These are stress tests with some artificial edges.
* Only seven of 31 training clips have a single annotated foreground layer. Future training should separate normal webcam scenes from multi-person composites and include real occlusions. A useful next comparison would train the small decoder and temporal correction jointly on longer sequences. Include a loss on large false foreground regions away from the outline. Keep a new set of people and rooms untouched for the final test.

## What quantization changed

We tested post-training quantization (PTQ) and quantization-aware training (QAT). The latter simulates rounding during training. Weights are packed in blocks of 32. Biases and the final refinement head retain half precision. The worker expands the weights once. Both approaches then run the same WebGL floating-point operators. The narrower channel counts save arithmetic. The smaller bit depths save download bytes. The separate [integer WebGPU path](int-network.md) uses actual 8-bit dot products.

| Lean at 640, first four clips | Decoder bytes | Outline | Fast | Stable |
| --- | ---: | ---: | ---: | ---: |
| Floating point | 225,784 | 5.843 | 11.313 | 2.236 |
| 8-bit PTQ | 121,018 | 5.836 | 11.348 | 2.225 |
| 8-bit QAT | 121,018 | 5.770 | 11.047 | 2.219 |
| 6-bit PTQ | 93,082 | 5.858 | 11.220 | 2.265 |
| 6-bit QAT | 93,082 | 5.853 | 11.191 | 2.267 |
| 4-bit PTQ | 65,146 | 7.512 | 13.765 | 2.767 |
| 4-bit QAT | 65,146 | 6.370 | 12.018 | 2.830 |

The clearest recovery came at four bits. At eight bits QAT helped the Lean student on these clips, but simple PTQ gave the best portrait outline score on the full-width HD decoder. The [checkpoint table](compact-results.csv) covers 36 exports, including matched training controls. All 36 round-tripped without changing the already quantized numeric weights.

## Time to first protected frame

We measured the [actual camera worker](startup14.mjs) starting with a generated 1280 × 720 test image. Each measurement starts when creating the worker and ends after its first synchronized processed frame. Files are served locally. Permission prompts, the meeting handshake and Internet download delays are excluded. The table shows medians of four runs with alternating order and fresh browser contexts. Browser GPU caches can persist between contexts. The [36 trials](measurements/startup14.csv) include the slower first load.

| Mask | Beta 13 | Concurrent loads alone | Concurrent loads and compilation |
| --- | ---: | ---: | ---: |
| WebGL 448 | 331 ms | 304 ms | 235 ms |
| WebGL 640 | 355 ms | 362 ms | 306 ms |
| WebGPU 448 | 2,175 ms | 1,999 ms | 848 ms |

The worker requests model data, the selected renderer and the history shader together. WebGL submits a group of programs before checking link status where the browser supports parallel compilation. It validates every program before use. On a failed batch it retries the original graph. WebGPU reuses identical pipeline descriptors within a device and starts independent compilation jobs together. At 448, 59 accelerated operations need 44 different compute pipelines. The fallback retains synchronous floating-point construction.

## Sustained processing and calls

Processing time in milliseconds per frame uses the median of each round's eight-frame batch averages. The repeat series used a minimum of 1.6 seconds of measured work per round. The table shows the main candidates.

| Mask | Round 1 | Round 2 | Median of rounds |
| --- | ---: | ---: | ---: |
| HD 640, 8-bit PTQ | 14.51 | 18.38 | 16.44 |
| HD 640 | 14.45 | 14.81 | 14.63 |
| HD 640 (repeat series) | 12.18 | 12.13 | 12.15 |
| HD 640 + Rapid | 13.32 | 27.94 | 20.63 |
| Lean 640, float | 11.66 | 11.82 | 11.74 |
| Lean 640 | 11.62 | 11.90 | 11.76 |
| Lean 704 | 14.89 | 13.69 | 14.29 |
| Lean 704 + Rapid | 13.26 | 16.55 | 14.90 |
| Neck 704 | 14.28 | 14.39 | 14.33 |
| Neck 704 (repeat series) | 13.30 | 13.19 | 13.24 |
| Lean 768 (repeat series) | 15.57 | 14.25 | 14.91 |
| Lean 768 + Rapid | 14.94 | 20.76 | 17.85 |
| XL 1024 | 19.73 | 22.49 | 21.11 |
| XL 1280 | 27.09 | 37.23 | 32.16 |

The [cost trials](measurements/cost14.csv) use a repeated portrait, low blur, 720p bitmap output, a completion fence after each eight frames, and two discarded warmup batches. They isolate the image processing. They omit camera pacing and WebRTC. Each round uses at least 1.225 seconds of samples after warmup. Timing variation was substantial. Some models running the same graph with different weights varied more between rounds than between models.

### Preview and WebRTC

The [four preview runs](measurements/preview14.csv) lasted 12 seconds each. At 720p HD 640 previewed at 30.08 fps. The two Lean 768 variants each reached 29.66 fps. Full XL reached 26.50 fps. Small values above the 30 fps capture rate reflect timer boundaries.

The [call trials](measurements/call14.csv) used a repeated eight-second loop of the original clips upscaled to 1920 × 1080 at 30 fps. This tests delivery at 1080p. It cannot measure native 1080p hair or edge detail. Low blur was active except for the raw control. Edge ran a sender with a preview and a receiver in separate browser contexts on the same laptop. No public network, relay, microphone or physical camera participated. These runs measure a shared CPU and GPU budget. A second device and a real network would change it.

The table gives rates in frames per second after two seconds of warmup. Displayed measures the change in total video frames minus dropped frames at the receiver, divided by elapsed time. Gaps count receiver video callbacks spaced at least 100 ms apart. Callback timing can reflect browser scheduling. Preview and displayed counts use different browser APIs. Runs 1a and 1b reversed order. Runs 1 to 4 lasted 16 seconds each. Run 5 used 24 seconds and run 6 used 32 seconds per case. VP8 used libvpx and H.264 used the AMD hardware encoder.

| Call | Mask | Output | Codec | Preview | Encoded | Decoded | Displayed | Gaps ≥100 ms |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1a | HD 640 | 720p | VP8 | 28.25 | 27.22 | 27.23 | 25.79 | 9 |
| 1a | Lean 704 | 720p | VP8 | 29.18 | 27.66 | 27.6 | 27.04 | 6 |
| 1a | Lean 768 + Rapid | 720p | VP8 | 29.69 | 29.1 | 29.04 | 27.98 | 4 |
| 1a | Lean 640 | 720p | VP8 | 29 | 27.61 | 27.55 | 26.86 | 2 |
| 1b | Lean 640 | 720p | VP8 | 29.37 | 28.36 | 28.36 | 27.73 | 2 |
| 1b | Lean 768 + Rapid | 720p | VP8 | 27.31 | 26.67 | 26.48 | 25.04 | 17 |
| 1b | Lean 704 | 720p | VP8 | 26.37 | 24.98 | 24.92 | 22.17 | 25 |
| 1b | HD 640 | 720p | VP8 | 29.37 | 28.61 | 28.54 | 28.04 | 4 |
| 2 | Automatic | 720p | VP8 | 28.94 | 28.04 | 27.92 | 26.48 | 6 |
| 2 | Lean 704 + Rapid | 720p | VP8 | 29.06 | 28.35 | 28.29 | 27.1 | 9 |
| 2 | Lean 768 | 720p | VP8 | 26.94 | 26.29 | 26.11 | 23.42 | 25 |
| 2 | XL 1024 | 720p | VP8 | 25.87 | 25.17 | 25.05 | 21.99 | 30 |
| 2 | XL 1280 | 720p | VP8 | 21.87 | 20.61 | 20.61 | 17.42 | 55 |
| 3 | Automatic | 1080p | VP8 | 28.87 | 27.6 | 27.6 | 27.16 | 6 |
| 3 | Lean 704 | 720p to 1080p | VP8 | 28.56 | 26.92 | 26.92 | 25.73 | 6 |
| 4 | HD 640 | 720p | H264 | 29.31 | 28.04 | 27.98 | 26.98 | 1 |
| 4 | Lean 768 | 720p | H264 | 28.94 | 28.03 | 27.98 | 26.73 | 5 |
| 4 | Lean 768 + Rapid | 720p | H264 | 29.37 | 28.67 | 28.61 | 25.8 | 1 |
| 5 | No effect | 1080p | VP8 | 30 | 29.94 | 30.07 | 29.44 | 4 |
| 5 | Automatic | 1080p | VP8 | 29.83 | 29.53 | 29.53 | 29.19 | 1 |
| 6 | Neck 704 | 720p | VP8 | 29.94 | 29.7 | 29.71 | 27.4 | 0 |
| 6 | Lean 768 | 720p | VP8 | 29.22 | 28.61 | 28.61 | 27.96 | 12 |
| 6 | Lean 640 | 720p | VP8 | 29.53 | 28.96 | 28.93 | 27.68 | 11 |
| 6 | HD 640 | 720p | VP8 | 29.72 | 29.15 | 29.15 | 28.62 | 1 |

Automatic at 720p used a 512-pixel mask for 407 of 463 preview frames. The first 1080p Automatic trial used 384 for 460 of 463 frames. The fixed 704 trial briefly delivered 720p during the 1080p test. In run 5 Automatic reached 29.19 displayed fps at 1080p, compared with 29.44 with effects off. Its masks were 384 or 448 pixels wide. The 1080p result shows the value of adaptation.

For the same Lean 768 model, H.264 displayed 26.73 fps versus 23.42 with VP8 in the short comparison. The Rapid variant did not show a consistent advantage with H.264. The tests are too short and variable to change codec policy. In the 32-second VP8 series the receiver displayed 27.96 fps with Lean 768 and 28.62 with HD 640. Lean 768 had 12 gaps of at least 100 ms compared with 1 for HD. That longer Lean trial beat the 23.42 fps short trial, so neither a single run nor the difference between codecs is a reliable speed estimate.

**Conclusion.** The laptop can render a compact high-resolution mask near 30 fps in preview. The results do not establish sustained 30 fps with XL quality in a call. Keep Automatic for calls. For the next model, prioritize errors where background stays sharp or a person disappears. Measure both at the receiver and on independent full frames before changing the default.

## Verification

The release passed 321 Node tests. The real browser checks covered desktop and emulated Pixel 7 layouts, an automatic local call, 12 WebGL versus WebGPU parity cases and five network dimensions. The [integer path checks](check-integer.mjs) exercised landscape and portrait, unsupported dimensions and simulated first-frame failures. The worker retried with the floating-point model and refused unprotected output when both attempts failed.

## Reproduction

From the meet folder use the [Edge runner setup](README.md#reproduce), [portrait cache instructions](compact.md#reproduce) and [video preparation](real-motion.md#reproduction). Save the original stills path as `PORTRAIT_ROOT`. Set `LAB` to a private directory with `compact` and `real` subdirectories. Set `DEEP` to the original decoder cache and `XL_WEIGHTS` to the full XL binary. Set `TEST_CAMERA` to the local 1920 × 1080 Y4M loop and use each manifest directory as `FIXTURES_ROOT` for the video tests. Before switching suites, change `FIXTURES_ROOT` back to the portrait folder. The cost suite uses the original stills with row 6. Calls use the eight-second movement loop described in [beta 12](MOVEMENT.md).

```powershell
$env:RUNS = '4'
node benchmarks/hd/startup14.mjs | Tee-Object "$env:LAB/startup.log"
$env:FIXTURES_ROOT = "$env:LAB/real/blind"
$env:SUITE = 'video'
$env:OUTPUT = 'bitmap'
$env:BATCH_VIDEO = '1'
$env:DIRECT_FIXTURES = '1'
$env:RUNS = '1'
$env:CASES = 'v640_deep_streamHold,v704_leanQAT_streamHold,v704_leanQAT_rapidHold,v1280_xl_streamHold'
npm run --silent bench:hd | Tee-Object "$env:LAB/blind1.log"
$env:FIXTURES_ROOT = $env:PORTRAIT_ROOT
$env:SUITE = 'cost'
$env:RUNS = '2'
$env:DURATION_MS = '1225'
npm run --silent bench:hd | Tee-Object "$env:LAB/cost.log"
$env:SUITE = 'call'
$env:DURATION_MS = '16000'
$env:CASES = 'live640,v704_leanQAT_streamHold,v768_leanQAT_rapidHold,v640_leanQAT_streamHold'
npm run --silent bench:hd | Tee-Object "$env:LAB/call1.log"
python benchmarks/hd/round14.py
```

Names encode the long dimension, the decoder and the recurrent correction. For example, `v704_leanQAT_rapidHold` uses a 704 × 416 mask, the 8-bit Lean student and the Rapid recurrent fit. The [trial loader](trial14.mjs) serves experimental workers in memory only. The optional direct fixture server binds to loopback on an ephemeral port and serves only the listed image and label pairs. [round14.py](round14.py) collects saved JSON lines under `LAB` using the run names in the CSV files.

The sample commands run one comparison per suite. To reproduce other rows, use the same cases and trial lengths as the CSVs. For experimental models set `HD_OUTPUT` to `1` for 1080p or `PREFER_H264` to `1` for H.264. Clear those flags before returning to VP8 at 720p. Use the `play` suite for preview only. Keep labels, model checkpoints, frame caches and raw logs outside the served project.
