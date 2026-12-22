# Lower precision kernels on integrated Radeon graphics

This experiment targets work done on every video frame. The model download is unchanged. All measurements used one Edge installation and the same Ryzen 5 5500U laptop as [the multiresolution study](MULTI.md).

## What changed

The [beta 15 WebGPU implementation](https://github.com/pseudosavant/ps-web-tools/blob/8b64c84/meet/longpipe-integer.js) already computes 22 pointwise convolutions and four spatial convolutions with packed signed 8-bit products and 32-bit integer sums. The [experimental module](kernels16.mjs) changes an additional ten intermediate tensors. It stores four ReLU6 values in one 32-bit word immediately after expansion. The depthwise shader reads these values directly. Scaling its weights by 6/255 once during initialization avoids scaling the input on every tap. This variant is called `compact`. Depthwise arithmetic remains floating point in this case.

| Network dimensions | FP16 bytes | Compact bytes | Saved per frame with one write and one read |
| --- | ---: | ---: | ---: |
| 448 × 256 | 3,462,144 | 1,731,072 | 3.30 MiB |
| 640 × 384 | 7,418,880 | 3,709,440 | 7.08 MiB |

Only the ten affected tensors are counted. At 30 fps the corresponding reduction in logical data movement is about 99 or 212 MiB/s. Physical DRAM traffic depends on cache reuse and eviction. We did not measure hardware bandwidth counters.

The other variants explore different tradeoffs.

- `fp16` uses the tuned floating-point pointwise, depthwise and upsampling kernels from [the earlier comparison](int-network.md). `stock` is the original floating-point reference for numerical differences. `int` uses the beta 15 kernels.
- `compact+u4` packs eight activations into four bytes using a step of 6/15. The shader extracts low and high nibbles in alternating groups. There are no native four-bit multiplications. `compact+unorm` instead uses normalized byte packing and unpacking. `compact+early` keeps floating point below a spatial width of 48.
- `coarse` moves the last 32-channel pointwise convolution before bilinear upsampling, using packed byte dot products on one quarter as many pixels. Interpolation commutes with the affine transformation in exact arithmetic. Clamping stays after interpolation. This approximation changes rounding and incurs extra tensor transfers.
- `tile` reuses decoder weights across four adjacent spatial positions in each invocation. `cache` stores each pixel's signed activations in a local array during the dynamic range reduction. `pair` unrolls pointwise accumulation by two input groups. `stripe` assigns adjacent lanes to adjacent output channels.
- `link` writes signed bytes and a persistent zero halo directly between each pair of decoder convolutions. This removes two dispatches and two floating-point intermediates. The original half-precision rounding is retained before packing.
- [Additional kernels](kernels16-extra.mjs) implement integer arithmetic on the newly compressed features. `depth` multiplies four byte lanes after unpacking into integers. `dot` transposes groups of four spatial taps to feed signed packed dot products with per-channel scaling. `head` packs the 32-channel upsampled features and uses signed byte dot products for the two-feature output layer. The final RGB stage stays in floating point.
- `correct` applies the [previously calibrated per-channel bias adjustments](int-network.md) to the pointwise convolutions. `half` uses half this correction. The estimates use a separate training split and change no dispatches. They target the Small encoder. The experimental HD decoder also changes the bottleneck weights, so the last estimate can be inaccurate there.

## Results

The strongest combination was **compact + dot + link + head**. This uses 37 packed integer stages in place of 26. The remaining operations include the stem, interpolation and final RGB processing. The number of GPU dispatches drops by two. At 448 × 256, also counting the two eliminated FP16 intermediates and the final upsampled feature map, this combination saves about 2.69 MiB of tensor storage. At 640 × 384 it saves 5.76 MiB. These figures exclude weights, command buffers and allocator overhead.

### Complete 1080p effects worker

These are median milliseconds per frame for the paired worker tests. Both rounds replay the same frame, with order reversed. The [48 worker measurements](kernels16-worker.csv) include the first storage-only comparison and the later combined test shown below. A worker time below 33.33 ms does not establish 30 displayed fps.

| Model and blur | Beta 15 A | Combined A | Beta 15 B | Combined B | Time saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small 448 Low | 11.400 | 8.600 | 11.481 | 8.381 | 24.6% to 27.0% |
| Small 448 Very high | 11.463 | 9.813 | 12.350 | 9.694 | 14.4% to 21.5% |
| Small 512 Low | 12.650 | 9.556 | 14.212 | 9.519 | 24.5% to 33.0% |
| Small 512 Very high | 12.863 | 10.212 | 13.325 | 9.994 | 20.6% to 25.0% |

The combined pipeline beat beta 15 in all eight paired measurements. The simpler version with just compact and head was faster in one Very high measurement at 448. Two rounds per combination are too few to predict single-frame spikes or performance on other hardware.

### Full segmentation graph

These results include all network layers. They exclude the rest of the worker. Each series runs the original floating-point model as a numerical reference, even when it is absent from the timing table. The first two rows use only the initial 8-bit storage change for the last column. The final three compare the combined kernels to the preceding integer baseline. HD means the trained HD decoder loaded into a WebGPU test graph. It uses the Small encoder.

| Series | Input | Tuned FP16 ms | Beta 15 INT8 ms | New ms | Time saved vs INT8 |
| --- | --- | ---: | ---: | ---: | ---: |
| v448 | Small 448, 20 portraits | 13.08 | 7.97 | 7.60 | 4.6% |
| hdv | HD 640, 20 portraits | 19.39 | 12.57 | 11.28 | 10.3% |
| q640 | HD 640, 20 portraits | | 15.87 | 10.13 | 36.2% |
| qMotion | Small 448, 44 annotated video frames | | 7.61 | 5.14 | 32.5% |
| qCam | HD 640, 8 webcam frames | | 15.28 | 10.48 | 31.4% |

The baseline for HD 640 shifted from 12.57 to 15.87 ms on the same portrait set. This is one reason to keep the paired results together. The changes to thread layout, local caching, extra pixels per tile and unrolling generally provided small or inconsistent gains. The direct decoder connection reproduced compact-only output exactly on the validation set. Its main benefit is fewer dispatches and smaller storage. Moving the head to integer arithmetic and reducing activation traffic produced the more substantial speedups.

### Quality at network resolution

Each row uses the same input images and labels across all three variants. Lower opacity error is better. The 22 clips contribute two independent frame evaluations apiece. They do not measure temporal stability. The [four webcam clips](webcam.md) use estimates from Robust Video Matting. Agreement with that model does not establish accuracy.

| Dataset | Stock FP16 | Beta 15 INT8 | Combined | Beta 15 edge | Combined edge |
| --- | ---: | ---: | ---: | ---: | ---: |
| HD 640, 20 validation portraits | 2.882 | 3.023 | 2.887 | 23.164 | 22.986 |
| Small 448, 44 annotated video frames | 3.055 | 3.015 | 2.980 | 28.673 | 28.547 |
| HD 640, 8 webcam frames | 4.853 | 5.097 | 5.065 | 24.518 | 24.723 |

Whole-frame means improved slightly over the earlier integer graph. The webcam test showed more lost foreground, from 1.25 to 1.56 points, alongside lower excess background. The largest change from the earlier integer output reached the entire opacity range at individual pixels. A complete moving-video comparison is important before selecting defaults.

The four-bit intermediate saved only 3.8% relative to compact in the matched `bits` series. Portrait error rose from 1.658 to 2.092. The normalized byte alternative ran faster in that series and kept portrait error at 1.666. Its worker performance was less consistent. Bias calibration helped the HD validation set but hurt Small in the same test. Applying half the correction to the combined graph raised annotated video error from 2.980 to 3.049. There is no consistent reason here to add more aggressive activation compression or the calibration data.

## Method and reproduction

The [graph runner](kernels16-run.mjs) executes the complete WebGPU segmentation model on an already uploaded image. Setup, readback, camera transfer, history, blur, encoding and playback are excluded. It measures elapsed wall time with a completion fence after each batch. It discards one warmup batch per case and reverses the order every round. Each graph timing series repeats the last image of its quality set. Absolute times varied substantially across runs on this shared machine. Compare cases within a series.

[Per-run data](kernels16.csv) records median milliseconds, individual batch means and mean absolute opacity errors in percentage points. The field `delta` measures mean difference from stock FP16. `max` gives the maximum difference on a 0–1 scale. The later series also log differences from `int` in `intDelta` and `intMax`. Missing averages 1 minus predicted opacity on reference values above 250. Excess is mean predicted opacity on reference values below 5. The extra edge check selects reference values between 5 and 250 inclusive, or a change of at least 64 relative to the pixel immediately above or to the left. Output and labels are compared on the model grid before temporal filtering. These scores are separate from the full-resolution movement benchmark.

Use the [Edge runner setup](README.md#reproduce) with Git history containing beta 15. From the meet folder set `HD` to the benchmark cache root. Required inputs are `distill/validation` with the prior P3M portraits, `clips15.json` with the combined 22-scene fixture paths, `round15/data/hd` with the four webcam recordings and `time/int-moments.json` for the calibration variants. See [fixture instructions](MULTI.md#reproduction) and [calibration instructions](int-network.md#reproduce). No source images are included.

Set `WIDTH`, `HEIGHT`, `COUNT`, `ROUNDS`, `BATCH` from the numeric table. Set `HD16=1` for 640 × 384, otherwise `0`. Set `SPLIT` to `distill/validation` for portraits, `.` for 22 clips or `round15/data/hd` for webcam frames. The last two use frames 0 and 7 from each window. Set `MODES` to the comma-separated names in series order except `stock`, which is always scored. Run `node benchmarks/hd/kernels16-run.mjs`. The first screen used three portraits. Other portrait series use all 20. Timing rounds equal the number of populated ms columns.

The [worker runner](kernels16-worker.mjs) uses the [1080p worker protocol](MULTI.md#blur-and-full-processing-cost) with WebGPU and a startup guard against silent FP16 fallback. It includes the actual worker transfers, learned history and compositing. Run with `MODES=int,compact,compact+unorm` to reproduce the first series. Set `MODES=int,compact+head,compact+dot+link+head` for `qWorker3`. Two start attempts in that second series were discarded before timing because the renderer guard rejected an unintended WebGL selection. The runner now explicitly requests WebGPU. The worker uses the Small weights for both sizes.
