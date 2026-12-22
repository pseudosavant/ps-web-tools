# Recurrent segmentation experiments

These small cells learn how to revise the predicted foreground opacity as a person moves. The decoder still runs on every frame. The learned correction runs inside the WebGL worker, after the selected decoder and before full-resolution edge refinement. No source frame, motion history or per-user training enters the downloaded weights.

## Design

[Robust Video Matting](https://arxiv.org/abs/2108.11515) motivated recurrent prediction. [MatAnyone](https://arxiv.org/abs/2501.14677) motivated selective memory retention. These cells are independent experiments. They use neither paper's model weights. They do not require an initial mask from a user.

The inputs include the current mask, previous corrected opacity, current and previous color and local uncertainty. The spatial variants also sample four axial neighbors two mask pixels away. They estimate how opacity depends on local color. A regularized slope projects color differences between frames into an estimated change of opacity at each pixel. This helps distinguish a shifting edge from a flickering prediction. It does not compute a dense optical flow field.

The recurrent correction blends an updated prior with a proposal calculated from fresh evidence. The maximum absolute opacity adjustment is 0.24. The learned part has no influence at a raw opacity below 0.015 or above 0.985. The model cannot recover an arm if the base segmenter confidently misses it. History clears on explicit resets, non-increasing timestamps, gaps of 125 ms or more, and sufficiently large changes in nine color samples. The first frame uses the raw prediction. The browser also resets on fixture boundaries.

| Case | Inputs, hidden, outputs | Learned parameters | Purpose |
| --- | --- | ---: | --- |
| `gate` | 8, 8, 1 | 81 | Learn a scalar history weight |
| `recurrent` | 8, 8, 2 | 90 | Also learn the current opacity proposal |
| `spatial` | 16, 12, 1 | 217 | Control with historical channels zeroed |
| `motion` | 16, 12, 3 | 243 | Learn a coefficient for the projected color change |
| `guarded` | 16, 12, 3 | 243 | Clip positive corrections from the motion model |
| `steady` | 16, 12, 3 | 243 | Train with greater emphasis on temporal differences |
| `limited` | 16, 12, 3 | 243 | Cap positive corrections from steady at 0.04 and block them below 0.35 opacity |
| `memory` | 20, 16, 8 | 472 | Carry four additional learned features between frames |
| `cautious` | 20, 16, 8 | 472 | Penalize opacity in labeled background more heavily |
| `dash` | 16, 8, 3 | 163 | Smaller motion cell trained on speed changes and reversals |
| `action` | 20, 16, 8 | 472 | Add learned memory to the accelerated training |

The four-feature models retain a learned fraction of the previous state and blend in a bounded vector proposal. They emit both the updated opacity and the new features in one draw call. The extra pair of RGBA16F textures uses 3.75 MiB at 640 × 384. The other cells use only the two existing opacity and color buffers. The accelerated models forget old foreground more aggressively when a pixel changes from foreground to background.

## Training

The [original training and validation splits](DISTILLATION.md) supply 160 and 20 separate P3M portraits. The generator makes eight frames per subject at 640 × 384. It varies translation, rotation, light and blur. Two out of three subjects move over a separately translated patch sampled from another image within the same split. Some receive a flat background when no suitably clear patch exists. The remaining clips move the whole picture. These are controlled simulations. They lack realistic joint deformation, occlusion and real sensor noise.

Each image yields 1,280 fixed pixel trajectories sampled with replacement. One third favor substantial opacity changes, half favor uncertain predictions and the rest cover the image interior. Each trajectory has eight steps. The training split therefore contributes 204,800 trajectories, excluding validation. The recurrent graph backpropagates through all seven updates. We set the first step to the decoder prediction. The accelerated fits alternate standard batches with reordered training trajectories. Those extra sequences simulate displacements up to three times the base step and reversals. The validation sequences are unchanged.

All fits use Adam, 4,096 trajectories per batch and 12 epochs. The starting learning rate is 0.012 with cosine decay to 0.0008. Validation selects the checkpoint. Losses target absolute opacity error, error in the frame-to-frame change, moving boundaries and excess opacity over the background. The accelerated fits raise the moving-boundary multiplier from 1.6 to 3.8. The cautious fit raises the penalty on excess background from 0.22 to 2.2. None of the gradient or model selection steps uses the held-out VRM motion clips.

## Reproduction

Run from the meet directory after preparing the [private P3M training and validation folders](DISTILLATION.md) and configuring the [browser runner](README.md#reproduce). The following commands use CPU PyTorch with NumPy and Pillow. Use an external working directory. The cache step uses WebGL and saves one byte per pixel from the 640 student.

```powershell
$env:DISTILL_ROOT = 'C:/local/p3m'
$env:SEQUENCE_ROOT = 'C:/local/time/sequence'
python benchmarks/hd/temporal-scenes.py $env:DISTILL_ROOT $env:SEQUENCE_ROOT
node benchmarks/hd/cache-sequence.mjs
python benchmarks/hd/temporal-features.py $env:SEQUENCE_ROOT
python benchmarks/hd/temporal-features.py $env:SEQUENCE_ROOT --accelerate
python benchmarks/hd/temporal.py C:/local/time
python benchmarks/hd/temporal-export.py C:/local/time C:/local/time/temporal-weights.js
python benchmarks/hd/temporal-packing.py C:/local/time
```

The lab imports [the fitted parameters](temporal-weights.js). To evaluate a refit, replace that file with the exported copy. The validation scores use 8-bit masks and colors. Browser inference uses GPU textures and a scene-change guard. Small differences are expected. The validation measurements below use the sampled trajectories, so they have a different denominator from the full-frame browser tests.

## Synthetic validation

These errors are percentage points on opacity measured on the seven predicted frames in 25,600 validation trajectories. Change measures absolute error in opacity differences between successive frames. Fast measures opacity error when the target changed by more than 0.25. Stable measures change error when the target changed by less than 0.008. Excess counts extra opacity where the labeled opacity is below 0.02. Missing counts lost opacity where it exceeds 0.98. The validation pool helped select the training epoch and shares the motion simulator with the training pool. It cannot establish generalization to unseen video on its own.

| Fit | Overall | Change | Fast | Stable | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw 640 student | 11.264 | 6.964 | 15.483 | 2.957 | 1.456 | 12.326 |
| Gate | 11.234 | 6.453 | 15.790 | 2.477 | 1.451 | 12.256 |
| Recurrent | 11.080 | 6.423 | 14.879 | 2.502 | 1.576 | 11.943 |
| Spatial | 10.821 | 6.777 | 14.588 | 2.898 | 1.611 | 11.662 |
| Motion | 10.825 | 6.130 | 14.455 | 2.430 | 1.482 | 11.851 |
| Steady | 10.887 | 6.060 | 14.617 | 2.387 | 1.477 | 11.923 |
| Memory | 10.781 | 6.176 | 14.377 | 2.479 | 1.435 | 11.934 |
| Cautious | 10.895 | 6.184 | 14.408 | 2.516 | 1.246 | 12.183 |
| Dash | 10.916 | 6.294 | 14.217 | 2.582 | 1.484 | 12.053 |
| Action | 10.837 | 6.268 | 13.929 | 2.601 | 1.418 | 12.090 |

The motion-aware and spatial cells were close on overall error. The motion-aware cells cut flicker more. The accelerated training helped changing edges but cost some stability. Additional state helped on difficult motion and adds a render target. The selected [camera history module](../../longpipe-history.js) uses the steady fit. It keeps updated opacity and source color together in a pair of alternating textures. The [history tests](../../tests/longpipe-history.test.mjs) compare the learned constants in evaluation order, test independent streams and exercise time resets, texture reuse and initialization failure.

## Packing small cells

The [packing experiment](temporal-packing.py) encodes each weight matrix in a contiguous bit stream with one half-precision scale per output channel and half-precision biases. It decodes the actual bytes and evaluates the unrolled graph in FP32. Counts cover parameters alone. They exclude format headers, code and compression by HTTP. The average and maximum shifts are absolute differences from the FP32 fit in opacity percentage points.

| Model | Format | Bytes | Mean shift | Worst shift | Fast error |
| --- | --- | ---: | ---: | ---: | ---: |
| Steady | FP16 | 486 | 0.0014 | 0.044 | 14.618 |
| Steady | INT8 | 288 | 0.0307 | 0.721 | 14.625 |
| Steady | INT6 | 231 | 0.0688 | 2.584 | 14.678 |
| Steady | INT4 | 174 | 0.2716 | 9.944 | 14.608 |
| Action | FP16 | 944 | 0.0007 | 0.046 | 13.929 |
| Action | INT8 | 544 | 0.0156 | 1.210 | 13.931 |
| Action | INT6 | 432 | 0.1238 | 7.519 | 13.966 |
| Action | INT4 | 320 | 0.5828 | 24.039 | 14.102 |

INT8 changed very little on average. Four bits produced conspicuous outliers. This measures numerical sensitivity and packed size only. Decoding weights into floating-point constants leaves the shader's operation count unchanged. Packing the steady cell saves only 198 bytes over an equivalent binary FP16 representation. The camera module keeps the original fitted constants in JavaScript for simplicity.
