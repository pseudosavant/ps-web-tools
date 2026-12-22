# GPU acceleration and motion quality in Room to Meet

Beta 13 · December 21, 2026

**Keep 720p Automatic and WebGL 2 as the starting point on this laptop.** The largest speedup came from the WebGPU path. It now takes 10.11 ms instead of 16.49 ms for the 448 mask, including low blur and bitmap output. WebGL 2 still did the same size in 8.44 ms. The most repeatable quality gain was better tracking of fast edges. We measured little change in average outline quality.

These results apply to a Ryzen 5 5500U with integrated Radeon graphics, AMD device 164C, driver 31.0.21923.11000, Edge 159.0.4402.55 and Windows. They do not establish performance on other graphics drivers or phones. There was no controlled comparison against Google Meet.

## What changed

- Desktop Automatic and XL use a new learned correction on WebGL 2 at mask sizes of 448 and higher. WebGPU also uses it with the accelerated Small model. This applies to blur and background replacement. The model only uses prior color and opacity on the GPU. It needs no extra history texture. The current frame supplies every camera color in the final image.
- On eligible desktop WebGPU devices, 22 pointwise convolutions and four spatial convolutions now use packed 8-bit products. Other operations still use floating point. The app reuses the same Small download. The 640 WebGPU model is an experiment. The app caps WebGPU at 512 and reserves the larger models for WebGL 2.
- The [renderer comparison](../../longpipe-selection.js) uses the appropriate motion correction for each mode. The faster path needs half-precision shaders, packed dot products and Float16Array. The original floating-point path remains available. If first dispatch fails, the worker discards the failed output and tries processing the same frame on a fresh device. A failed retry follows normal camera protection rules.
- Lower GPU use and phones retain the simpler filter. Background effects still start off. No call data was used for training or testing.

## Finding the expensive layers

The original [dot product trials](quant.md) isolated one operation. Here we measured the complete network and compositor. A profiling pass with GPU timestamps pointed to the decoder. The tests below include conversion, inference, resizing, low blur and bitmap transfers. They exclude camera capture, encoding and delivery. Use the [raw timings](measurements/gpu13.csv) for initialization times and individual runs.

| 640 × 384 on WebGPU, original temporal filter | ms per frame |
| --- | ---: |
| Original floating-point graph | 33.37 |
| Specialized floating-point pointwise operations | 30.09 |
| Packed pointwise operations | 29.28 |
| Pack projection inputs directly from depthwise passes | 25.60 |
| Also specialize upsampling and the output head | 23.59 |
| Also pack the first spatial convolution in both decoder blocks | 23.19 |
| Pack all four spatial convolutions | 18.81 |

The [encoder](int-network.md) stores four signed 8-bit values per 32-bit word. A row of weights has its own scale. Unbounded inputs use a dynamic scale per pixel. Bounded activations use all 256 values. Tiny layers where conversion was expensive stayed floating point. The [decoder](wg-decoder.js) reuses kernel data across adjacent pixels. It handles the signed skip inputs and the bounded branch separately, including the padding at image edges. The signed limits of 36 and 42 came from activation ranges on training portraits. There is no CPU trip between layers.

| Full effect at 720p | Beta 12 | Beta 13 |
| --- | ---: | ---: |
| WebGPU 448 | 16.49 ms | 10.11 ms |
| WebGPU 640, lab only | 33.37 ms | 18.66 ms |
| WebGL 2 448 | 7.96 ms | 8.44 ms |
| WebGL 2 640 | 14.59 ms | 13.03 ms |

Each entry averages two run medians. The second run reverses the order. Each sample is eight frames with an explicit completion wait. Two warmup batches are discarded. The input is one repeated 720p portrait. The first series used at least 1.3 seconds and the second used at least 1.8 seconds per run. The 640 WebGPU comparison spans the two series. Variation in GPU clocks and competing work matters, especially for small differences. The new 448 WebGPU graph with the same motion correction but floating-point kernels took 15.10 ms. Compiling the accelerated graph took longer. In the two 448 runs initialization averaged 2.32 seconds instead of 0.98. The live app does not run the research instrumentation.

**What stayed in the lab.** Moving the WebGL pointwise projection ahead of interpolation gave nearly identical masks and conflicting timing results at 448 and 640. On four clips, quantizing only projections caused less outline drift than quantizing only expansion layers. At 640 on eight clips, bias correction reduced fast error from 13.568 to 13.460 but raised whole-image error from 1.123 to 1.140 and excess background from 0.576 to 0.609. We left it out.

## Tracking motion

The [training notes](motion-next.md) cover nine new fits and a second version of each with extra damping on quiet edges. Training used 143,360 synthetic 16-step trajectories from 160 portraits. Another 17,920 trajectories from 20 different portraits were used for validation. **Stream with hold** has 451 parameters. It looks at two rings of samples and learns when to keep history, adjust fresh opacity and respond to movement. The deployed network reads one previous state. It does not retain a 16-frame recording.

Nine variants went through the WebGL video test on the original eight scenes. We compared three finalists and beta 12 on [eight additional scenes](holdout.md) with 15 new foreground IDs. Four show one subject. The other four combine multiple subjects. In total there were 720 labeled frames across 16 scenes. Each scene has equal weight. The additional clips come from the same dataset. Some small crops needed enlargement, which limits conclusions about fine hair.

| WebGL 640, 16 scenes | Fast | Stable | Outline | Excess background | Missing foreground |
| --- | ---: | ---: | ---: | ---: | ---: |
| Beta 12 | 16.207 | 2.327 | 7.858 | 1.585 | 1.987 |
| Quiet | 15.399 | 2.464 | 7.882 | 1.554 | 2.026 |
| Shield with hold | 15.784 | 2.303 | 7.876 | 1.533 | 2.036 |
| **Stream with hold** | **15.610** | **2.281** | **7.840** | **1.541** | **2.030** |

Lower values are better. Units are percentage points of opacity. Outline covers a 12-pixel band at 720p. Fast measures absolute error where the label changed by at least 64/255 in consecutive edge bands. Stable measures error in the change at edges where the label moved by at most 2/255. Excess and missing measure the two opposite mistakes in background and foreground interiors. See [per-scene scores](measurements/motion13-scenes.csv) and [group means](measurements/motion13.csv).

Fast error fell in 15 of 16 clips, stable error in 12 and excess background in 14. The cost is a slight increase in lost foreground across all 16. The strongest gains came from overlapping subjects. Their fast error fell from 18.970 to 17.974. On the four new single-person clips it fell from 17.833 to 17.668, while outline error rose from 6.670 to 6.758. Across all eight new clips fast error fell from 18.401 to 17.821 and stable error from 2.180 to 2.088. Quiet responded faster but had worse flicker on both sets.

| Original eight clips | Outline before | Outline after | Fast before | Fast after |
| --- | ---: | ---: | ---: | ---: |
| WebGPU 448 | 8.665 | 8.345 | 17.631 | 16.673 |
| WebGL 448 | 8.422 | 8.255 | 17.431 | 16.548 |
| WebGL 640 | 6.024 | 6.001 | 14.012 | 13.399 |
| WebGL XL 1024 | 5.615 | 5.497 | 13.176 | 12.301 |
| WebGL XL 1280 | 4.802 | 4.675 | 11.948 | 11.185 |

The 640 mask is still behind the largest model on movement and fine edges. At 448, the new floating-point WebGPU control scored 8.285 on outlines and 16.600 on fast movement. Quantization loses a little of that gain. Compared with beta 12 the accelerated variant cut stable error from 3.356 to 2.998, but missing foreground increased from 1.079 to 1.169. The integrated GPU shaders and the research implementation gave identical scores at reporting precision on all seven measures in a 30-frame replay at 448 and 640.

## What a caller actually saw

We replayed the [eight-second movement loop](MOVEMENT.md) through Edge's fake camera at 1920 × 1080 and 30 fps. Both ends of the local VP8 call ran on the laptop in separate contexts with low blur on the sender. Displayed fps uses the change in total video frames minus dropped frames on the receiver. Video callback gaps of at least 100 ms count as stalls. This includes encoding, decoding and playback. It does not simulate a congested network.

| 16-second trial | Beta 12 displayed fps | Beta 13 preview fps | Beta 13 displayed fps |
| --- | ---: | ---: | ---: |
| 720p, WebGPU fixed 448 | 29.04 | 29.94 | 29.36 |
| 720p, WebGL fixed 640 | 27.92 | 29.87 | 29.73 |
| 720p, WebGL fixed XL 1024 | 21.04 | 21.19 | 17.55 |
| 1080p, WebGL Automatic | 29.10 | 29.56 | 28.54 |

The first 640 run had no receiver stalls. A later 20-second repeat displayed 27.59 fps with eight stalls. The 1080p trial spent the entire measured period at a 384 mask. The output was full HD, but that trial says little about fine detail. XL did better on accuracy and worse on playback. We are leaving it experimental.

**Automatic at 720p.** The first attempt delivered 25.10 fps after repeatedly changing sizes. The most permissive rule for holding 640 also struggled, averaging 26.03 fps over three 22-second runs. The release allows brief shader warmup at 640 and still responds quickly to severe frame loss. After an overload it requires both timely presentation and spare GPU time at 512 before trying 640 again. The three final 22-second trials displayed 27.26, 26.76 and 26.49 fps, averaging 26.84. Two 22-second beta 12 trials averaged 26.73. The difference is too small to claim a repeatable speedup in Automatic. The new trials spent 44.5% of preview samples at 640 versus 33% before. The rest mainly used 512. A separate 20-second Automatic WebGPU trial displayed 27.78 fps, staying at 448.

[All call measurements](measurements/delivery13.csv) include the rejected policies and the mask sample counts. Calls 1, 3 and 5 use the pinned beta 12 renderer. Calls 2, 4 and 6 are intermediate trials. Calls 7 and 8 use the final policy. Do not compare startup times across versions. The reference run reads older files from Git during loading.

## Reproduction

From the meet folder, follow the [Edge setup](README.md#reproduce) and [previous data preparation](MOVEMENT.md). No source frames, user camera recordings or masks ship with this report. The [holdout instructions](holdout.md) cover the new clips. Set `FIXTURES_ROOT` to each manifest directory in turn for the video tests, then the portrait directory with row 6 for cost. Set `TEST_CAMERA` to the local movement loop for calls. These examples use the PowerShell environment variables consumed by the runner.

```powershell
$env:OUTPUT = 'bitmap'
$env:SUITE = 'video'
$env:BATCH_VIDEO = '1'
$env:CASES = 'packDeep_steady,packDeep_quiet,packDeep_shieldHold,packDeep_streamHold'
npm run bench:hd
$env:CASES = 'production448,speed448_streamHold,production640,speed640_streamHold'
npm run bench:hd

$env:SUITE = 'cost'
$env:RUNS = '2'
$env:DURATION_MS = '1800'
$env:CASES = 'wg448_stock,speed448_streamHold,speed448_streamHoldFP,packFast_steady,packFast_streamHold,packDeep_steady,packDeep_streamHold,speed640_streamHold'
npm run bench:hd

$env:SUITE = 'call'
$env:RUNS = '3'
$env:DURATION_MS = '22000'
$env:CASES = 'live720'
npm run bench:hd
node benchmarks/hd/check-integer.mjs
```

Use `REFERENCE12=1` only with production call cases for the earlier renderer. The [aggregator](round13.py) reads captured JSON lines under `LAB` and writes anonymous tables under `LAB/measured`. Its input stems match the run column in each CSV. For example, `calls7.log` is the final three-run WebGL Automatic case. The [production GPU check](check-integer.mjs) covers portrait, landscape, both effects, simpler filter modes and injected first-dispatch failures. It requires a hardware WebGPU adapter with the accelerated features.

## Next experiments

- Train with real consecutive frames and an explicit penalty for losing interior foreground. Fine single-person edges and moving hands are the most useful targets. Reserve a new set of subjects for the next evaluation.
- Measure lower compilation cost and fewer model changes in sustained calls. Compare on additional iGPUs before changing the renderer default. Test the larger decoder in WebGPU only when the full call has enough headroom.
