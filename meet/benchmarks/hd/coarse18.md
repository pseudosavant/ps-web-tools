# Fitting the HD encoder at smaller input sizes

This [experiment](coarse18.py) asks whether a smaller first stage can preserve foreground and remove background without a new pass at inference. All fits reuse the HD decoder. Only the existing Small encoder weights change. Every model starts with the [Scale encoder](encoder16.md). The new checkpoints and private images stay outside the site.

## Geometry

At a fixed channel count, halving one input dimension halves the nominal convolution work. Shifting from 640 × 384 to 576 × 320 removes 25% of the pixels. A 512 × 288 grid removes 40%. This reduces the Small encoder from 311.89 million multiply-accumulates per frame to 233.92 or 187.13 million. The actual browser cost also depends on memory, workgroup occupancy and the compositor.

The [grid adapter](coarse18.mjs) keeps the HD decoder on the two smallest grids, including the 512 width that ordinarily selects Small. The WebGPU dispatcher allows the five extra grids in both orientations. All lengths are multiples of 32. For a final feature plane with an odd area, the optional fused projection lowers its workgroup width until it divides the number of pixels exactly.

| Flag appended to `v640_deep_streamHold~stock~single~~shipped` | Grid |
| --- | --- |
| `+grid512` | 512 × 288 |
| `+grid544` | 544 × 320 |
| `+grid576` | 576 × 320 |
| `+grid608` | 608 × 352 |
| `+grid640` | 640 × 352 |
| No flag | 640 × 384 |

Each new input also changes the physical reach of the model, its aspect ratio and the shape of any later correction surface. Compare each fit with Scale at the same input size before attributing differences to training.

## Supervision and evaluation

The [loader](coarse18_data.py) uses 31 labeled clips, eight webcam segments and 160 portraits for training. It reads the original crops from the [staged training setup](staged18.md), the original webcam frames and the [portrait split](NEXT.md). The four-sample camera filter approximates the WebGPU input. Resized colors are stored in bytes to limit memory use. Alpha is independently resampled from the label. The [VRM video terms](real-motion.md#data-and-separation) include noncommercial restrictions. Webcam labels are estimates from Robust Video Matting.

Each batch has three frames or three portraits in the same orientation. Each cycle contains two VRM windows, one webcam window and two portrait batches. A window starts on an [XL keyframe](gate17.py) and continues with two consecutive labeled frames. These keyframes are predictions from lower-resolution inputs. The other frames never use a previous mask as a target. All portraits have their own cached XL prediction. The auxiliary absolute error against XL gets less weight where it disagrees with the label. The label loss includes absolute error and binary cross entropy to reach confidently wrong predictions. Video also penalizes changes in residual error and errors on moving pixels. All fits use the same source order and layer shapes. The augmentation generator has its own seed.

A review of source thumbnails and labels revealed that some background footage includes people who have zero opacity in the supplied foreground label. Examples include training videos 9, 25 and 30, and someone in a doorway in validation video 34. Hard-negative mining skips ten ambiguous source clips unless the background has been replaced. All six validation clips are reported. A separate screened result excludes videos 8 and 34 when selecting checkpoints. The other four include two very small subjects. This screen was selected from the labels and source images before fitting. Background label errors can remain.

The [scorer](encoder16-check.py) evaluates opacity alone, before temporal filtering or final color guidance. It measures mean absolute error on the whole image, outline, nearly transparent and nearly opaque interiors. Video adds error on moving edges and change in prediction error on nearly stationary edges. Missing regions have no contribution to the corresponding mean. One score per clip has equal weight. The validation window is the central four frames in each of the six VRM clips and two webcam clips. It also includes 20 portraits. The full browser comparisons use separate sequences.

## Matched fits

| Encoder flag | Grid | Change |
| --- | --- | --- |
| `eScale` | Both | Unmodified beta 16 Scale control |
| `eTransfer` | 576 × 320 | Resolution transfer using the label, XL and motion losses |
| `eGuard` | 576 × 320 | Also penalize hard foreground and background errors and signed lag |
| `eShift` | 576 × 320 | Guard with smaller, moving, off-center subjects |
| `eByte` | 576 × 320 | Shift with mixed precision during training |
| `eHalfview` | 512 × 288 | Shift at 512 |
| `eByteSmall` | 512 × 288 | Byte at 512 |

The hard loss uses absolute foreground and background regions defined from independent labels. It adds penalties for losing more than 13% opacity on a nearly opaque subject or predicting over 12% opacity in a distant background region. A support floor limits the influence of very small or mislabeled regions. The webcam sequences have lower weight and no extra foreground or background mining.

Shift shrinks a cutout to 34–72% of its original dimensions. The cutout moves slightly across the frame near one side. Its background is a textured patch from the training portraits with very low teacher and labeled opacity. Each transformed video keeps its background fixed across three frames. The original foreground RGB already includes the original background in translucent regions, so some boundary artifacts can survive this operation. Half of the VRM and portrait batches use this transform.

The [packed approximation](coarse18_math.py) uses row-wise signed weight quantization, dynamic scales on unconstrained activations, byte storage for ReLU6 tensors and separate scales for signed decoder skips. The gradient passes through rounding. Every checkpoint is reloaded from the actual FP16 export and scored through this same approximation. CPU convolutions still accumulate in FP32. Half-precision driver arithmetic and fused operations can produce different results on the browser GPU.

## Findings

The six fits and validation passes took 672 seconds with three CPU threads on the Ryzen 5 5500U during untimed browser replays. Each fit used 160 AdamW updates with a cosine schedule starting at 0.000008. We selected the best trained checkpoint at intervals of 40 steps. Scale is a separate control and is eligible to win each comparison. The selected checkpoint can differ between experiments. The [complete measurements](coarse18-validation.csv) also allow comparisons at equal numbers of updates.

The table reports the six labeled validation clips together. Scores are opacity percentage points. Lower values are better.

| Input | Fit | Step | Whole | Outline | Excess | Missing | Fast | Stable |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 576 | Scale | 0 | 5.538 | 14.334 | 4.554 | 12.750 | 24.964 | 3.943 |
| 576 | Transfer | 40 | 5.097 | 13.957 | 4.645 | 9.735 | 25.104 | 4.342 |
| 576 | Guard | 40 | 5.014 | 13.825 | 4.659 | 9.281 | 25.086 | 3.971 |
| 576 | Shift | 80 | 4.980 | 13.415 | 4.469 | 4.151 | 25.278 | 3.393 |
| 576 | Byte | 160 | 4.841 | 13.351 | 4.533 | 3.593 | 25.362 | 3.394 |
| 512 | Scale | 0 | 5.341 | 15.569 | 3.626 | 6.787 | 24.082 | 3.134 |
| 512 | Halfview | 40 | 5.506 | 15.306 | 4.108 | 6.480 | 23.875 | 3.417 |
| 512 | ByteSmall | 40 | 5.635 | 15.129 | 4.493 | 6.222 | 23.782 | 3.425 |

**Smaller, off-center cutouts helped retention at 576.** At step 80, Guard missed 12.525 points of opaque foreground and Shift missed 4.151. Their respective whole-image errors were 5.179 and 4.980. Shift had 0.333 points more moving-edge error. Byte had the lowest whole-image error among the selected 576 fits. At the same 160 updates Shift and Byte were closer, with whole-image errors of 4.896 and 4.841. The difference is too small to infer a reliable benefit from quantization-aware training here.

At 512 the existing Scale model kept backgrounds out of focus more reliably than the two new fits. Both new fits reduced missing opacity and improved motion slightly at a cost in background error and stable-edge flicker. The validation score alone cannot determine whether these changes generalize to new clips.

The [CPU comparison](coarse18-parity.csv) uses Scale on eight inputs per resolution, including one portrait orientation. The packed approximation reduced mean absolute discrepancy against the browser from 0.275 to 0.185 points and median discrepancy from 0.084 to 0.053. It was closer on 15 of 16 inputs. Video 24 remained sensitive to arithmetic differences. Its errors were 1.599 at 512 and 0.648 at 576, with a worst pixel of 96.201. Use the browser measurements for small differences and final decisions.

## Reproduction

Set `HD` to the private data root from the [beta 17 setup](STUDY17.md#reproduction). Prepare the staged source crops, beta 17 anchor cache and original Scale encoder first. Use the same CPU PyTorch, NumPy and Pillow environment from the earlier studies. Run the commands from `meet`. The browser comparison also requires `PLAYWRIGHT_PATH` and `CHROME_PATH` from the earlier harness.

~~~powershell
node --test benchmarks/hd/coarse18.test.mjs
python -B benchmarks/hd/coarse18-check.py $env:HD
$env:LAB = "$env:HD/round18"
node benchmarks/hd/coarse18-check.mjs | Tee-Object "$env:LAB/coarse-match.log"
python -B benchmarks/hd/coarse18.py $env:HD --threads 3 --steps 160 --period 40
python -B benchmarks/hd/coarse18-results.py $env:LAB
~~~

The [CPU check](coarse18-check.py) verifies quantization gradients, source transforms and backpropagation through both kinds of forward pass. It writes local validation inputs and outputs for the [hardware comparison](coarse18-check.mjs). That script compares both CPU variants to WebGPU on exactly the same inputs. It bypasses camera ingestion, temporal state and the final blur to isolate differences in the neural graph.

The trainer writes a separate CSV and binary per fit under `round18/encoder`. Use `--models` with one or more model names to select the remaining fits. For example, `--models shift byte` compares two fits. Existing fit logs are protected. Use `--run repeat` for a second run under a fresh subfolder.
