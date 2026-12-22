# Motion-aware backgrounds in Room to Meet

Beta 12 · December 21, 2026

**Use Automatic at 720p for calls.** The trained 640 model recovered 74% of the outline accuracy gap between the previous 448 model and the original full XL reference. On pixels moving quickly, it recovered 64% of that gap. The fastest fixed 640 movement trial reached 29.8 preview and 28.1 displayed frames per second. Full XL still misses 30 fps on the test machine.

## What changed

- Desktop WebGL 2 can warm a 640 × 384 model in a second worker while the current protected effect keeps playing. It reuses the Small encoder and adds 369,110 bytes of decoder parameters distilled from XL and human labels.
- Automatic considers actual frame delivery as well as GPU completion time. It can skip a shader build on the way to 640. A smaller camera image, slow processing or a failed optional download can lower the ceiling. The same processed track stays connected throughout.
- **Lower GPU use** keeps the simpler filter and a ceiling of 448. Automatic at 1080p on desktop WebGL reserves more time for output and encoding with the same size ceiling. WebGPU and mobile have a separate 512 ceiling. Effects still start off.
- Desktop **XL (experimental)** starts with the smaller model. A healthy WebGL 2 worker can then load packed XL at 1024 × 640. With 1080p enabled and sustained headroom it can reach 1280 × 768. The setting is a preference, never a promise that XL stays active.
- Larger WebGL masks can sample the camera texture directly for ordinary unrotated frames up to 1080p. The network combines interpolation and the last prediction pass, skips unused outputs and can specialize shaders one at a time after startup. The vendor path remains available if the fused shaders cannot compile. The [network test](../check-network.mjs) compares against the original kernels.
- The new recurrent correction runs on desktop WebGL masks of width 448 and up in Automatic and XL. It can fall back to the original smoothing shader. It needs no server or CPU readback. The worker discards blank warmup history before the first real frame.

## Eight motion clips

The study covers 52 configurations. We tested 32 on all eight scenes. Each table entry is the equal-weight mean over eight 30-frame scenes. Lower is better. Scores are opacity errors in percent. The outline uses a 12-pixel band around the labeled boundary at 1280 × 720. Fast measures current error where the label changed by at least 64/255 within consecutive edge bands. Change measures error in the predicted opacity difference. Stable measures residual change where the label changed by at most 2/255. Whole covers the full image.

| Model | Outline | Fast | Change | Stable | Whole |
| --- | ---: | ---: | ---: | ---: | ---: |
| Previous 448 | 8.637 | 17.583 | 8.628 | 3.353 | 1.320 |
| 448 with learned correction | 8.422 | 17.431 | 8.251 | 3.112 | 1.309 |
| 512 with learned correction | 7.884 | 17.015 | 8.134 | 3.006 | 1.463 |
| Original Small at 640 | 6.380 | 14.815 | 7.385 | 2.490 | 1.402 |
| Distilled 640 | 6.312 | 14.286 | 7.133 | 2.726 | 1.163 |
| **Distilled 640 with learned correction** | **6.024** | **14.012** | **6.711** | **2.474** | **1.140** |
| 640 with extra motion memory | 6.010 | 13.575 | 6.787 | 2.550 | 1.133 |
| Original XL at 1024 | 6.126 | 13.610 | 6.678 | 2.682 | 1.208 |
| Packed XL at 1024 with learned correction | 5.615 | 13.176 | 5.863 | 2.030 | 1.065 |
| Original XL at 1280 | 5.120 | 11.999 | 5.773 | 2.091 | 1.201 |
| XL at 1280 with learned correction | 4.982 | 11.960 | 5.464 | 1.895 | 1.187 |
| **Packed XL at 1280 with learned correction** | **4.802** | **11.948** | **5.279** | **1.694** | **1.091** |

The 640 result is close to the original 1024 model on outlines. Fast movement remains harder. The full packed model improved mean outline error by 6.2% and stable-edge change by 19% versus original full XL. Its fast error improved only 0.05 percentage points. On the additional four scenes alone, fast error got worse, from 14.36% to 14.64%. This sample cannot establish general superiority.

A better outline does not guarantee less visible background. Average excess opacity in the labeled background was 0.63% for previous 448, 0.64% for corrected 640 and 0.96% for corrected packed full XL. Missing foreground was 1.04%, 0.89% and 0.09% respectively. Background effects should never be the only protection for sensitive material.

[Model averages](measurements/motion-scores.csv) and [per-scene results](measurements/motion-scenes.csv) include all variants. Compare rows with the same scenes. A four-scene row can represent either group.

## What the network learned

[Robust Video Matting](https://arxiv.org/abs/2108.11515) inspired recurrent prediction. [MatAnyone](https://arxiv.org/abs/2501.14677) inspired selective retention when something changes. Our [training study](temporal.md) covers nine fits and two additional constrained variants. No weights from either paper are used.

The base network still sees each frame independently. The 243-parameter **steady** cell takes its prediction, the previous corrected opacity, local colors and color changes. It estimates how far the edge has shifted and learns how much to trust that estimate versus a fresh prediction. The result feeds into the next frame. It can stabilize a shoulder and adjust an uncertain hand edge. It cannot recover a hand the first model confidently marked as background. The renderer always uses the current picture for color.

The cell was trained through seven recurrent updates on 160 simulated eight-frame sequences. Another 20 sequences selected checkpoints. Relative to the same 640 decoder without it, steady reduced outline error by 4.6%, stable-edge change by 9.3% and fast error by 1.9%. A spatial control without history scored 6.124% outline and 13.790% fast. The strongest evidence for recurrence is improved stability, with mixed results on the fastest pixels.

The **action** fit used accelerated trajectories, reversals and four additional learned memory channels. It improved fast error on both groups relative to steady. It also needed another 3.75 MiB at 640 and gave up some stability. The **cautious** fit yielded 5.978% outline error and 13.942% fast. The browser uses steady for the browser because it reuses the existing texture pair. Action is the next candidate for testing on longer clips with occlusions.

## HD architecture and GPU cost

[Google's HD segmentation description](https://research.google/blog/high-definition-segmentation-in-google-meet/) and [Efficient Heterogeneous Video Segmentation at the Edge](https://arxiv.org/abs/2208.11666) motivated a lighter decoder. The [prototype](pointwise.py) replaces spatial convolutions with per-pixel channel mixing at several feature scales. It uses ridge regression for initialization, followed by 240 training updates per variant with intermediate features, XL guidance and human labels. It keeps the existing encoder. This tests one architectural idea. It does not reproduce Google's encoder, training set or current Meet service.

The following comparison uses the **original four scenes only**. Times are median milliseconds per frame in two short GPU batch trials, in opposite orders. They exclude WebRTC. Warmup and shader compilation are separate.

| 640 decoder | Outline | Fast | Trial 1 | Trial 2 |
| --- | ---: | ---: | ---: | ---: |
| Distilled spatial decoder | 6.93% | 13.62% | 13.00 | 20.79 |
| Replace second convolution in each block | 8.76% | 15.98% | 12.48 | 16.90 |
| Keep one spatial convolution | 11.67% | 19.18% | 11.44 | 16.08 |
| Replace all four | 16.04% | 22.85% | 11.31 | 10.41 |

The fastest prototype lost too much detail. A jointly trained encoder with a high-resolution feature path is a more promising direction than substituting layers in a frozen feature hierarchy.

[Two 1.25-second trials](measurements/work.csv) put steady 640 at 12.88 and 24.31 ms, packed 1024 at 19.68 and 19.74 ms and packed full XL at 26.70 and 28.74 ms. Even a batch average below the 33.3 ms frame budget can miss real-time delivery. Copies, queueing, presentation, video encoding and decoding all compete for resources.

## What a participant actually saw

The [call log](measurements/motion-calls.csv) separates the sender's preview callbacks, WebRTC decoding and the receiver's total video frames less dropped frames. Automatic can switch masks several times. Counts in the last columns sample the active worker at preview callbacks. They approximate how much time it spent at each size. A callback gap of at least 100 ms counts as a stall. Mask quality was measured separately on the unencoded input. A row with changing masks has no single fixed-model accuracy score.

These are the final VP8 movement trials, plus one forced full XL comparison. The mask sizes are landscape widths. All but the last row requested 720p video.

| Setting | Preview fps | Decoded fps | Displayed fps | Masks sampled |
| --- | ---: | ---: | ---: | --- |
| Automatic | 28.24 | 28.04 | 27.13 | 286 at 448, 33 at 512, 148 at 640 |
| Fixed 640 | 29.82 | 29.50 | 28.11 | 492 at 640 |
| XL preference | 28.85 | 28.16 | 27.38 | 253 at 512, 190 at 640, 33 at 1024 |
| Fixed XL 1024 | 27.70 | 27.67 | 25.67 | 457 at 1024 |
| Forced full XL | 19.31 | 17.36 | 14.68 | 310 at 1280 |
| Automatic 1080p | 29.94 | 29.61 | 29.37 | 29 at 384, 465 at 448 |

The 1080p output held its requested size throughout that trial. The subject outline was inferred on a smaller grid. The forced full XL test used the lab override to measure the largest model even at 720p.

In earlier VP8 movement passes, fixed 640 and 1024 displayed 24.67 and 22.10 fps. Hardware H.264 delivered 25.86 and 22.04. Changing codecs did not resolve the performance gap. In the final talking-head loop, fixed 640 displayed 28.80 fps. Automatic used 640 for 458 of 479 samples and displayed 26.79 fps. XL had already dropped to 640 before measurement and displayed 26.85 fps. A faster trial does not imply a repeatable speedup.

Three stress trials requested 1080p with larger masks. Fixed 640 displayed 24.85 fps, dipped to 720p and finished at 1080p. Fixed 1024 displayed 19.36 fps and ended at 720p. Adaptive XL displayed 25.86 fps, reached 1080p again and used a 1024 mask for only 16 of 449 preview samples. This is why Automatic keeps extra headroom for 1080p.

## Can fewer bits help?

**For downloads, yes.** The [packed model](quant.md) omits unused heads and stores most XL coefficients in signed 8-bit groups of 32 with a shared 16-bit scale. It shrinks the file from 15,236,450 to 8,026,296 bytes, a 47.3% reduction before compression. The worker checks the file digest and reconstructs FP16 once per worker load. It does not save ongoing WebGL arithmetic or texture storage. Quantizing the recurrent cell would save only 198 bytes.

Blindly applying the same approach to the 640 student was harmful. Across the original four scenes the outline error rose from 6.93% to 10.56% at eight bits, 21.05% at six bits and 48.24% at four bits. Selective packing with steady reached 6.020% across eight scenes, close to the 6.024% FP16 result, but had higher whole-image error and retained more background. The 640 add-on keeps its original precision and shares the Small encoder.

**For inference, promising in specific layers.** Six [WebGPU kernel timings](measurements/dot.csv) using [packed dot products](https://developer.chrome.com/blog/io24-webassembly-webgpu-2) were 1.55× to 2.38× faster than the tested FP16 kernels even with activation packing. These are isolated channel-mixing layers, three using cached activations and three with synthetic inputs. The next test is end-to-end WebGPU inference with per-channel quantization, including conversion boundaries and calibration on independent moving footage.

## Scope and reproduction

Edge 159.0.4402.55 on one Windows laptop with a Ryzen 5 5500U and integrated Radeon 164C. WebGL 2 used ANGLE D3D11. Both ends of a local WebRTC connection ran on this machine. No participant footage, real webcams, remote peers or private meetings were used. These results do not establish parity with Google Meet, mobile performance or long-call thermal behavior.

Follow the [data sources and setup](NEXT.md#sources-and-test-design) and [training instructions](temporal.md#reproduction). Keep all inputs outside the website. Only code, measurements and derived parameters belong here. The [Longpipe weights license](../../vendor/background-effects/longpipe/WEIGHTS_LICENSE) covers the base model. The eight clips use real moving subjects on composited backgrounds from the same VRM-10K test shard. Rows 10, 23, 53 and 60 are the earlier scenes. Rows 2, 33, 41 and 59 are additional subjects with headwear, dance, body motion and a tablet. Resizing some crops magnifies label errors. No VRM frames were used to fit the models.

Run from the meet directory. Use the lab environment in the [setup guide](README.md#reproduce). Set `LAB` to a private output folder, `DEEP` to the 640 decoder cache and `XL_WEIGHTS` to the original XL binary. Generate the second set with `python benchmarks/hd/prepare-next.py SHARD OUTPUT --extra`. For each set, point `FIXTURES_ROOT` at its manifest directory. Use small groups of cases if GPU memory is limited.

```powershell
$env:SUITE = 'video'
$env:BATCH_VIDEO = '1'
$env:OUTPUT = 'bitmap'
$env:CASES = 'detailed,packFast_steady,pack512_steady,packDeep,packDeep_steady'
npm run --silent bench:hd
$env:CASES = 'packDeep_action,pack1024_q8_steady,packXL,packXL_q8_steady'
npm run --silent bench:hd
python benchmarks/hd/pointwise.py
$env:CASES = 'mlpLocal640,mlpHybrid640,mlp640'
npm run --silent bench:hd
```

Use `SUITE=cost`, `RUNS=2` and `DURATION_MS=1250` for batched GPU timing. For calls, set `TEST_CAMERA` to a 30 fps 1920 × 1080 Y4M file with 4:2:0 pixels. The movement loop concatenates the 240 manifest images in order and scales them with bicubic sampling. The speech loop uses seconds 12 to 15 of [Raw Video](https://commons.wikimedia.org/wiki/File:Raw_Video.webm). Both are upscaled inputs. Neither establishes native 1080p hair quality.

```powershell
$env:SUITE = 'call'
$env:RUNS = '1'
$env:DURATION_MS = '16500'
$env:TRACE_SAMPLES = '1'
$env:CASES = 'live720,live640,liveXL,live1024,live1080'
npm run --silent bench:hd
```

Calls have two seconds of warmup. The CSV run names `delivery`, `speech` and `tuned` are earlier development passes with the original timing policy or intermediate thresholds. They ran for 16, 15 and 16 seconds. The `final`, `repeat` and `stress` passes use the release policy for 16.5, 16 and 16 seconds. Only `speech` and `repeat` use the talking head. The [aggregation script](motion-report.py) reads JSON-line logs by basename under `LAB`. To rebuild the two downloads, set `PACKED_OUT` to an existing private folder and run `node benchmarks/hd/package-models.mjs`. Verify both hashes against the worker before replacing the files.
