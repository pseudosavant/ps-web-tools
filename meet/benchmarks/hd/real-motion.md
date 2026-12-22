# Training on real movement

This experiment fine-tunes the [beta 13 recurrent cell](motion-next.md) on consecutive video. The earlier trajectories simulated motion by moving samples through eight still-image predictions. Here a pixel stays at one output position while the person, lighting and scene move. A moving hand can pass over that location and reveal a different part of the background.

## Data and separation

The [clip extractor](video-training.py) reads the first training shard of [VRM-10K](https://huggingface.co/datasets/xsourse/VRM-10K), revision `f13afb2a856c96694b89b34d49584d834077c6bd`. Lehan Yang and colleagues describe it in [VRMDiff](https://arxiv.org/abs/2503.10678). It uses VideoMatte240K foregrounds from Storyblocks with DVM backgrounds. The dataset is listed under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). We used it locally for noncommercial research. The extractor takes frames 44 through 75 at 30 fps. Each clip uses a fixed crop. All annotated foreground layers contribute to the target opacity. These are real recordings of moving people composited onto backgrounds. The short clips and crops limit conclusions about actual cameras, individual hairs and long calls.

| Role | Clips | Frames | Distinct foreground IDs |
| --- | ---: | ---: | ---: |
| Training | 31 | 992 | 69 |
| Validation | 6 | 192 | 11 |
| Blind browser comparison | 6 | 192 | 12 |

The [offline checks](real-motion-check.py) confirm no video or foreground ID crosses these splits. The foreground IDs are also disjoint from the 23 IDs in earlier evaluation clips. The browser exports raw 640 × 384 masks from the existing distilled decoder for training and validation. The trainer reads only those two splits. Source footage, trajectories and video-trained weights remain outside the website.

At the midpoint of each training and validation clip, raw opacity error averaged 4.514% on the matching label. It was 4.799% on the previous label, 4.797% on the next and 24.121% with vertically flipped labels. This checks readback orientation and temporal alignment. Two frame transitions triggered the scene reset, one each in training and validation.

## Sampling

[Feature extraction](real-motion-features.py) draws 3,072 tracks per clip with replacement. One quarter of anchor events target rapid label changes near uncertain predictions. Another quarter target fractional labels. The remaining four eighths target quiet pixels, foreground loss, excess background and general uncertainty. Sampling falls back to uncertain predictions when a category is empty.

Each training example spans 16 consecutive frames including its chosen event. The 95,232 tracks provide 1,428,480 recurrent updates per epoch. Validation uses the full 32 frames for each of 18,432 tracks. The nine color probes reset history at abrupt changes as in the browser. The checks compare the two neighborhood rings with an independent scalar calculation and confirm that trajectories track the same pixel without skipping frames.

## Optimization

[Training](real-motion.py) uses seven CPU epochs of Adam with batches of up to 4,096 tracks, gradient clipping at 1 and a cosine schedule ending at 0.00025. Every fit trains through the quiet-edge hold used in beta 13. Lean starts from Glide. The other fits start from Stream. Wide duplicates each hidden unit and splits its outgoing weights asymmetrically. A numerical check verifies the enlarged network starts with the same outputs. Mixed adds 95,232 sampled synthetic training tracks per epoch from the earlier study.

| Fit | Inputs | Hidden | Parameters | Initial rate | Fast | Change | Stable | Excess | Missing | Fractional |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| live | 24 | 16 | 451 | .0030 | 6 | .90 | 1.25 | 2.4 | 1.00 | .5 |
| guard | 24 | 16 | 451 | .0025 | 5 | .95 | 1.50 | 2.5 | 2.50 | .4 |
| kinetic | 24 | 16 | 451 | .0045 | 10 | .80 | 1.15 | 2.6 | 1.50 | .5 |
| detail | 24 | 16 | 451 | .0035 | 4 | 1.00 | 2.00 | 2.8 | 1.75 | 3.0 |
| lean | 16 | 8 | 163 | .0050 | 6 | .95 | 1.30 | 2.5 | 1.50 | 1.0 |
| wide | 24 | 32 | 899 | .0035 | 6 | .95 | 1.30 | 2.5 | 1.50 | 1.0 |
| mixed | 24 | 16 | 451 | .0020 | 6 | .95 | 1.30 | 2.5 | 1.50 | 1.0 |
| rapid | 24 | 16 | 451 | .0055 | 28 | .60 | 1.35 | 1.3 | .95 | .5 |

Fast and Fractional add weight to the unit absolute opacity loss. Fast covers changes of at least 0.25. Fractional scales with four times label opacity times transparency. Change penalizes incorrect temporal differences, with extra Stable weight below 0.008 label movement. Excess and Missing penalize too much opacity below 0.02 and too little above 0.98, respectively.

The validation score adds absolute and temporal error plus 0.45 times fast, 0.85 times stable, 0.62 times excess and 0.42 times missing. All models use the same checkpoint criterion. These metrics oversample challenging points. Their scale differs from full-image browser scores. The offline fit measures the raw recurrent stage before final edge refinement.

## Track validation

Each score is a percentage of the opacity range. Lower is better. The selected epoch is based on validation only. The baseline and all eight fits use the same quiet-edge hold.

| Fit | Epoch | Overall | Change | Fast | Stable | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw | n/a | 23.209 | 7.213 | 26.432 | 6.004 | 23.582 | 17.563 |
| Stream, beta 13 | n/a | 22.481 | 5.625 | 23.830 | 4.446 | 23.317 | 17.236 |
| live | 7 | 22.275 | 5.506 | 24.278 | 4.281 | 21.552 | 17.660 |
| guard | 7 | 22.121 | 5.524 | 24.799 | 4.264 | 22.309 | 16.213 |
| kinetic | 6 | 22.159 | 5.646 | 23.881 | 4.412 | 21.534 | 17.253 |
| detail | 7 | 22.097 | 5.400 | 24.291 | 4.196 | 22.005 | 17.201 |
| lean | 2 | 22.395 | 5.347 | 24.338 | 4.143 | 22.819 | 17.563 |
| wide | 6 | 22.118 | 5.511 | 24.129 | 4.290 | 21.756 | 17.069 |
| mixed | 7 | 22.160 | 5.528 | 23.884 | 4.328 | 22.448 | 16.914 |
| rapid | 6 | 22.051 | 5.646 | 23.112 | 4.441 | 22.521 | 17.120 |

Rapid lowered fast error by 3.0% relative to Stream. Guard missed less foreground and Lean gave the lowest stable error. Rapid had slightly higher temporal change error. Each fit faces a tradeoff on this sample.

## Blending fits

[The 32 additional trials](real-motion-blends.csv) tested combining Rapid with another fit. Sixteen evaluated both networks at each uncertain pixel. They mixed the three raw network outputs before applying the recurrent equations. The color gate uses smoothstep on the maximum absolute change in a color channel. The opacity gate uses smoothstep on four times absolute disagreement between previous corrected opacity and current raw opacity, clamped to one. The gate's result is the weight of Rapid. Detail with the opacity gate lowered all six errors relative to Stream but required both evaluations.

The remaining sixteen used fixed coefficient interpolation. Equal-width models started from the same hidden units, so corresponding weights and biases could be mixed before inference. The result is one 451-parameter cell. The three retained trials improved all six metrics on these validation tracks. Their small differences require independent browser checks.

| Fixed fit | Overall | Change | Fast | Stable | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 25% Detail, 75% Rapid | 22.072 | 5.570 | 23.360 | 4.375 | 22.360 | 17.220 |
| 15% Detail, 85% Rapid | 22.064 | 5.599 | 23.254 | 4.401 | 22.423 | 17.183 |
| 25% Guard, 75% Rapid | 22.059 | 5.603 | 23.412 | 4.399 | 22.360 | 17.111 |

## Reproduction

Use the private clip preparation in [video-training.py](video-training.py) and point `REAL` to the directory containing `frames` and `blind`. Set `REPLAY` to the earlier private `next-training.npy` from [the synthetic study](motion-next.md#reproduction). The check requires NumPy, Pillow, PyTorch, PyArrow and Node. The cache export uses the [Edge runner environment](README.md#reproduce). Run these commands from the meet directory.

```powershell
python -B benchmarks/hd/video-training.py "$env:LAB/train.parquet" $env:REAL
python -B benchmarks/hd/video-training.py "$env:LAB/train.parquet" $env:REAL --blind
$env:SEQUENCE_ROOT = "$env:REAL/frames"
$env:VIDEO_TRAIN = '1'
node benchmarks/hd/cache-sequence.mjs
python -B benchmarks/hd/real-motion-features.py $env:REAL
python -B benchmarks/hd/real-motion.py $env:REAL --replay $env:REPLAY
python -B benchmarks/hd/real-motion-check.py $env:REAL --blends
```

The trainer writes `real-motion-weights.json` into the private experiment directory. The check replays the exported coefficients with and without the hold correction. The independently reserved browser clips provide a second comparison after selection.
