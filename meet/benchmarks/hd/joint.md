# Joint decoder and motion training

The [previous video experiment](real-motion.md) trained a temporal correction against fixed predictions. This one lets temporal loss change the decoder itself. The release still uses the existing architecture. The fitted checkpoints and training imagery live outside the website.

## Inputs

[Cache preparation](joint-cache.py) runs the Small encoder in Edge and saves three FP16 activation maps per frame. [The trainer](joint.py) keeps that encoder frozen. All fitting takes place offline on the CPU. There are no meeting captures.

| Source | Training | Validation | Frames per clip | Target |
| --- | ---: | ---: | ---: | --- |
| [VRM-10K](real-motion.md) | 31 clips | 6 clips | 8 | Combined reference opacity |
| [Webcams](webcam.py) | 8 clips | 2 clips | 16 | RVM MobileNetV3 predictions |

The VRM windows use the middle eight frames of the earlier 32-frame sequences. The webcam windows use frames 82 through 97. Their labels are estimates from another model. Agreement with them cannot establish actual edge quality. Training and validation share no clip IDs or annotated foreground IDs within each dataset. The cache has 376 training frames and 80 validation frames. Each checkpoint evaluation uses the central four validation frames per clip. Independent test clips never enter this cache.

## Training

Each optimizer step samples four consecutive 640 × 384 frames from one training clip. Successive steps alternate between domains to balance their influence. The decoder predicts all pixels. The sampled temporal term uses 2,048 fixed camera positions per step. One quarter each target reference changes, ambiguous initial predictions, large initial errors and uniform coverage. Empty categories fall back to uniform samples. A point can be drawn more than once.

The current and previous predicted opacity, changes in RGB, and two rings of four spatial samples feed the 451-parameter Stream correction. Its previous corrected opacity supplies the recurrent state. The differentiable feature calculation mirrors [the shader](motion-next.js), including scene cuts and the quiet-edge hold. Gradients flow back through neighboring values and earlier frames to all trainable decoder layers. The full-frame term combines absolute opacity error, cross entropy and a penalty for drifting from the starting decoder. We give less weight to recurrent errors on webcam clips because their reference is a model prediction.

All three runs use Adam for 96 steps with cosine decay. The output head starts at one third of the decoder rate. The recurrence starts at 0.0018. Gradients are clipped separately. We export the original FP16 weight layout, with no new quantization, channels or inference passes. Checkpoints are tested every 24 steps after FP16 rounding. We retain the best fine-tuned checkpoint even when the untouched starting model scores better. The selection score averages domains and weights whole-frame, excess and missing errors by 1, 0.88 and 0.72. It adds the six sampled errors in CSV order with weights 0.32, 0.18, 0.20, 0.32, 0.24 and 0.21.

| Fit | Starting decoder | Initial decoder rate | Added background penalty | Added fast penalty | Selected step |
| --- | --- | ---: | ---: | ---: | ---: |
| joint | HD | 0.000022 | 2.1 | 6 | 48 |
| jointLean | Lean | 0.000011 | 1.6 | 8 | 96 |
| gentle | HD | 0.000004 | 1.1 | 10 | 48 |

## Validation

The first three errors use the raw decoder before history. Excess and Missing measure positive error on near-transparent background and negative error on opaque foreground, respectively. Fast and Stable include temporal correction on 4,096 sampled positions per clip. Fast measures absolute error when opacity changes by more than 0.25. Stable measures residual frame-to-frame change when opacity changes by less than 0.008. All errors are percentage points of opacity. Smaller is better. The starting decoder determines which difficult positions are sampled, so compare temporal scores only within a given starting architecture.

| Domain | Fit | Whole | Excess | Missing | Fast | Stable |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| VRM | HD baseline | 5.489 | 6.176 | 15.148 | 22.924 | 6.714 |
| VRM | joint | 4.816 | 4.052 | 19.714 | 21.596 | 5.345 |
| VRM | Lean baseline | 4.822 | 4.405 | 6.402 | 20.613 | 5.503 |
| VRM | jointLean | 4.664 | 3.758 | 7.917 | 20.445 | 4.748 |
| VRM | gentle | 5.418 | 5.752 | 16.473 | 21.465 | 6.629 |
| Webcam | HD baseline | 0.908 | 0.054 | 0.184 | 15.537 | 1.367 |
| Webcam | joint | 0.969 | 0.064 | 0.574 | 16.777 | 1.862 |
| Webcam | Lean baseline | 1.057 | 0.098 | 0.428 | 16.899 | 1.441 |
| Webcam | jointLean | 1.034 | 0.082 | 0.580 | 15.891 | 1.217 |
| Webcam | gentle | 0.884 | 0.058 | 0.293 | 15.197 | 1.433 |

The strongest relative improvement was on Lean. Its combined validation score fell from 25.59 to 25.01. Stable-track errors fell 13.7% on VRM and 15.6% on webcam validation. Its raw background excess decreased on both domains. Missing foreground increased on both, which can appear as holes in a person. Both HD variants scored worse than the starting HD model overall (30.45 and 30.14 vs 29.89). These small samples are used to select checkpoints and cannot establish generalization.

[The ablations](joint-results.csv) also evaluate each new decoder with the original temporal correction and each new correction with the original decoder. Most of the improvement in Lean came from updating the decoder. On the webcam sample, changing only the decoder lowered fast error from 16.90 to 15.72. Adding the new temporal correction raised it to 15.89 while lowering stable error from 1.31 to 1.22. This reflects a tradeoff between tracking movement and suppressing flicker.

[Checks](joint-check.py) compare all recurrent inputs with the earlier NumPy implementation on a synthetic scene cut and track gradients back to the first frame. The starting HD decoder's predictions differ from the eight-bit GPU readback by 0.0097 percentage points on average across 48 VRM validation frames. The check also reloads serialized weights and compares the resulting validation errors to the selected checkpoint.

## Reproduction

Use the [Edge runner environment](README.md#reproduce). Set `LAB` to the private output directory and `DEEP` to the HD checkpoint directory. Point `VRM_FRAMES` to the [prior clips](real-motion.md#reproduction), `CAM_FRAMES` to the [webcam frames](webcam.py) and `LEAN` to [lean.json](compact.md#reproduce) from the prior compact fit. Use Python with CPU PyTorch, NumPy and Pillow. Run from the meet folder.

```powershell
python -B benchmarks/hd/joint-cache.py $env:VRM_FRAMES "$env:LAB/joint/vrm"
python -B benchmarks/hd/joint-cache.py $env:CAM_FRAMES "$env:LAB/joint/cam" --length 16
python -B benchmarks/hd/joint.py $env:LAB "$env:DEEP/deep.json"
python -B benchmarks/hd/joint.py $env:LAB $env:LEAN --name jointLean --rate .000011 --leak 1.6 --speed 8
python -B benchmarks/hd/joint.py $env:LAB "$env:DEEP/deep.json" --name gentle --rate .000004 --leak 1.1 --speed 10
python -B benchmarks/hd/joint-check.py $env:LAB --reference $env:VRM_FRAMES --lean $env:LEAN --gentle
```

For browser testing use the same runner as in [beta 14](VIDEO.md#reproduction). For example, `v640_joint_jointHold` loads both new parts, `v640_joint_streamHold` swaps only the decoder and `v640_deep_jointHold` swaps only the temporal correction.
