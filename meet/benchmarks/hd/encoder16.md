# Training the first-stage encoder

The earlier [joint experiment](joint.md) kept the image encoder frozen. This experiment allows the error from the full mask to change the first layers, including the initial image adapter. The [new trainer](encoder16.py) reuses the existing trained HD decoder and holds it fixed. Every export retains the same graph, input dimensions and memory layout. Any gain from these checkpoints has to come from better masks. The number of operations at inference is unchanged.

## What changed

The CPU implementation mirrors the Small model's input adapter, stem, depthwise and pointwise convolutions, all ten inverted residual blocks and the three feature maps consumed by the HD decoder. It preserves asymmetric padding for strided convolutions. Gradients pass through the frozen decoder to the encoder. Training computes in FP32. Each checkpoint is rounded to FP16, with half-float interstage storage emulated during validation. The projection and residual addition share one rounding step.

The trainer verifies an exact binary round trip before the first update. It also reloads each selected checkpoint and compares every parameter. A separate [validation script](encoder16-check.py) checks that the binary header and every value outside the approved encoder and input adapter ranges are unchanged. Each model still occupies 2,119,038 bytes in the original Small file format. The model data stays in private research storage.

The unmodified CPU encoder and cached WebGL encoder features fed the same frozen HD decoder. The mean absolute difference in opacity was 0.0522 points across 48 composited frames, 0.0101 across 32 webcam frames and 0.0072 across 20 portraits. The largest single-frame mean difference was 0.2331 points. This is close agreement for these examples. It limits how much weight to give tiny changes.

## Where the compute goes

At 640 × 384, the encoder including the image adapter has 311.9 million nominal multiply-accumulates per frame. This counts convolutions over padded positions. It excludes residual additions, nonlinearities, the decoder and the compositor. The [cost calculation](encoder16.py) counts the three nonzero output channels of the fused input projection and its four stored channels.

| Encoder stage | Millions of multiply-accumulates | FP16 output writes in MiB |
| --- | ---: | ---: |
| Input adapter, stem and stage 0 | 39.57 | 2.81 |
| Stage 1 | 67.28 | 5.98 |
| Stage 2 | 46.45 | 2.34 |
| Stage 3 | 53.28 | 1.54 |
| Stage 4 | 105.32 | 1.82 |

The reference graph writes 14.49 MiB of logical operator outputs. The ten expansion and ten depthwise tensors account for 10.92 MiB. Both use bounded activations. Storing those twenty outputs at eight bits could save 5.46 MiB of writes per frame if the next operation consumes them directly. At 30 fps that is about 164 MiB/s of logical writes before counting any reads. Actual memory bus traffic depends on caching, padding, conversion passes and operator fusion. This estimate cannot establish a speedup. The late pointwise projections are candidates for faster arithmetic. Stage 1 is the larger opportunity for avoiding intermediate writes.

## Five fits

The [video data](joint.md#inputs) contains 31 composited clips and eight webcam clips for fitting, with six additional composites and two webcams for validation. Each video step uses three adjacent frames. The training pool includes 376 frames in total. Two video updates in three use composited examples with known opacity. The rest use [webcam reference masks](webcam.md) predicted by Robust Video Matting. Those masks can themselves have errors.

| Name | Trainable parameters | Initial rate | Steps | Selected step | Change |
| --- | ---: | ---: | ---: | ---: | --- |
| Context | 638,640 | 0.000012 | 72 | 18 | Last six residual blocks only |
| Motion | 693,144 | 0.000004 | 72 | 18 | Entire encoder, including the adapter, with a motion loss |
| Retain | 693,144 | 0.000008 | 72 | 18 | Add penalties for losing opaque foreground and high-confidence prior predictions |
| Distill | 693,144 | 0.000006 | 110 | 110 | Alternate video with all 160 training portraits |
| Scale | 693,144 | 0.000006 | 110 | 110 | Same as Distill with smaller subjects in 37 of the 55 portrait batches |

Context starts with cached GPU features. The other four models process RGB directly. All fits use AdamW with cosine decay, a global gradient norm limit of 0.15, absolute opacity error, binary cross entropy and a penalty for drifting from the original HD prediction. The motion loss penalizes changes in residual error across successive frames, with extra weight when the reference opacity moves by more than 0.25. This supervises the encoder across time. It introduces no new recurrent state or additional pass during playback.

Distill uses the [existing portrait split](NEXT.md) with both annotated opacity and cached XL predictions. The XL contribution starts at 38% and decreases with squared disagreement from the annotation. In Scale, the trainer shrinks subjects to 45% through 76% of their original dimensions, varies horizontal position and composites them over a resized background patch. The patch is the lowest-opacity tile in a four-by-four partition of the preceding training image in the batch, wrapping around. A one-image batch uses its own background. This tests whether emphasizing distant subjects can prevent large foreground omissions. Synthetic composites can introduce artificial boundaries. No evaluation recordings or portraits entered training.

## Checkpoint selection

The [selection measurements](encoder16-fits.csv) use the central four frames of each validation recording. Context, Motion and Retain evaluate every 18 steps. Distill and Scale evaluate every 22. We retain the lowest scoring updated checkpoint to compare it against the untouched model, even if the starting point is better.

The score averages the two source groups equally. It weights whole-frame error, excess background, missed foreground, fast motion error and residual change by 1, 0.42, 0.34, 0.18 and 0.33. The last term includes uncertain predictions as well as ambiguous target pixels. That region depends on the candidate. The separate comparison below uses the same label-defined regions for every candidate.

## Fixed-region comparisons

The [measurements](encoder16-check.csv) include all 80 video validation frames and 20 validation portraits. Every model runs the complete encoder at a 640 × 384 grid, rotated for portrait inputs. These are raw masks before temporal filtering or high-resolution reconstruction. They test the updated encoder in isolation. The video clips were also used for checkpoint selection. Use separate browser test clips to judge generalization.

Values are opacity percentage points, lower is better. Outline covers a six-pixel radius around the annotated silhouette. Excess and Missing use nearly transparent background and nearly opaque foreground outside the outline. Fast measures absolute error at outlines changing by at least 64/255. Stable measures residual change at outlines moving by at most 2/255. The mean gives each clip or image equal weight within a dataset. Webcam measurements show agreement with another model.

| Dataset | Encoder | Whole | Outline | Excess | Missing | Fast | Stable |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Composites | Original | 5.534 | 16.779 | 5.948 | 16.130 | 23.264 | 3.619 |
| Composites | Context | 5.521 | 17.721 | 5.505 | 17.702 | 23.352 | 3.587 |
| Composites | Motion | 5.550 | 17.185 | 5.793 | 16.776 | 23.292 | 3.551 |
| Composites | Retain | 5.560 | 17.561 | 5.661 | 17.344 | 23.371 | 3.578 |
| Composites | Distill | 5.551 | 16.674 | 6.062 | 15.840 | 23.346 | 3.587 |
| Composites | Scale | 5.342 | 15.158 | 5.991 | 12.655 | 23.281 | 3.764 |
| Webcams | Original | 0.923 | 10.257 | 0.038 | 0.101 | 17.419 | 0.728 |
| Webcams | Context | 0.922 | 10.259 | 0.033 | 0.108 | 17.447 | 0.731 |
| Webcams | Motion | 0.922 | 10.256 | 0.036 | 0.104 | 17.416 | 0.729 |
| Webcams | Retain | 0.922 | 10.266 | 0.035 | 0.105 | 17.389 | 0.727 |
| Webcams | Distill | 0.914 | 10.188 | 0.036 | 0.099 | 17.324 | 0.717 |
| Webcams | Scale | 0.919 | 10.229 | 0.036 | 0.104 | 17.384 | 0.720 |
| Portraits | Original | 0.830 | 7.938 | 0.281 | 0.057 | n/a | n/a |
| Portraits | Context | 0.839 | 7.973 | 0.296 | 0.064 | n/a | n/a |
| Portraits | Motion | 0.835 | 7.966 | 0.287 | 0.059 | n/a | n/a |
| Portraits | Retain | 0.846 | 8.024 | 0.310 | 0.061 | n/a | n/a |
| Portraits | Distill | 0.854 | 8.095 | 0.329 | 0.050 | n/a | n/a |
| Portraits | Scale | 0.838 | 8.014 | 0.290 | 0.052 | n/a | n/a |

Scale preserved more of the subject on the composited clips. Missed foreground fell by 21.5% and outline error fell by 9.7% compared with the unchanged model. Stable-edge error rose by 4.0%. Fast-motion error barely changed. Only four of six composite clips had qualifying fast changes inside the outline. The other two are excluded from that one metric for every candidate.

Distill gave the closest whole-frame agreement with the webcam reference. All five fits increased whole-frame error on the validation portraits. Some differences are smaller than the discrepancy between the two encoder implementations. These results support continued work on training scale and background variety. They do not establish that replacing the current encoder improves actual calls.

## Reproduction

Run from the meet directory using CPU PyTorch, NumPy and Pillow. Set `HD` to a private cache directory. Prepare [the 640-pixel portrait caches](NEXT.md#reproduction) under `HD/distill` and `HD/deep`, including `deep.json`. Prepare [the video caches](joint.md#reproduction) under `HD/round15/joint/vrm` and `HD/round15/joint/cam`. Keep the source data, fitted weights and logs outside the served project.

~~~powershell
python -B benchmarks/hd/encoder16.py $env:HD --check
python -B benchmarks/hd/encoder16.py $env:HD
python -B benchmarks/hd/encoder16.py $env:HD --name motion --stage 0 --motion --lr .000004
python -B benchmarks/hd/encoder16.py $env:HD --name retain --stage 0 --motion --protect --lr .000008
python -B benchmarks/hd/encoder16.py $env:HD --name distill --stage 0 --motion --protect --distill --steps 110 --period 22 --lr .000006
python -B benchmarks/hd/encoder16.py $env:HD --name scale --stage 0 --motion --protect --distill --scale --steps 110 --period 22 --lr .000006
python -B benchmarks/hd/encoder16-check.py $env:HD context motion retain distill scale
~~~

The output directory is `HD/round16/encoder`. Each candidate replaces only the Small binary in an isolated runner. Use the unchanged HD decoder. The [Longpipe weights license](../../vendor/background-effects/longpipe/WEIGHTS_LICENSE) and the source datasets' terms apply to these private training artifacts.
