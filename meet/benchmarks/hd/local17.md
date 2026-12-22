# Learning a correction at camera resolution

A cheap mask already identifies most of the person. We trained nine small networks to predict a bounded change in opacity at each selected **output pixel**. The [shader](local17.js) reads its current full-resolution color and a neighborhood of the coarse mask. The goal is to follow moving hands even when the previous mask in the same area looked confident.

## Inputs and selection

The [beta 16 hybrid model](uncertainty16.md) scores a 160 × 96 grid for the 640 × 384 HD mask. Its single-channel texture stores eight bits per location. Bilinear lookup gives a risk score for each output pixel. When that score is below a fixed threshold, the guided opacity passes through immediately. Above the threshold the correction fades in smoothly, reaching full strength at 2.5 times the threshold. This avoids sorting or transferring risk scores back to the CPU. Nearby pixels can take different branches. The fraction selected does not measure GPU time saved.

Four central features describe guided opacity, its difference from bilinear opacity, the current camera color's distance from coarse color and risk. Each ring samples four neighbors at offsets along the horizontal and vertical axes. The radii are 1.5, 3.75, 10 and 26 coarse pixels, in order. Four statistics per ring summarize the mean opacity, color-weighted opacity, a local linear projection from color to opacity and the opacity range. Wider fits add a second color weight, local variance, total color support and the position of the center within the sampled opacity range.

The ReLU network predicts one signed correction. Its maximum magnitude is the smaller of 0.62 and the sum of two terms. The first is 1.85 times opacity times transparency. The second is a fixed coefficient for each model times the largest opacity range across rings. This allows a confident prediction to change when an adjacent region disagrees. Sparse sets that second term to zero. All variants clamp output opacity to the unit interval.

## Training data

The [data builder](local17-data.py) consumes the original HD decoder and the [joint encoder cache](joint.md#inputs). The correction is trained on consecutive frames and uses the current mask at inference. It adds no new recurrent state. The browser also uses its existing temporal filter. This offline comparison uses raw decoder predictions so the browser measurements remain the best test of the complete pipeline.

| Source | Training | Validation | Opacity target |
| --- | ---: | ---: | --- |
| [Labeled motion](real-motion.md) | 31 clips × 8 frames | 6 clips × 8 frames | Combined opacity at 640 × 384 |
| [Webcam](webcam.md) | 8 clips × 16 frames | 2 clips × 16 frames | Robust Video Matting at 1920 × 1080 |
| [Portraits](NEXT.md) | 160 stills | 20 stills | Supplied opacity at the original dimensions |

The [webcam extractor](local17-camera.py) replays frames 82 through 97 and warms up on the six preceding frames. It keeps the native 1080p image, runs the offline model at its quarter-scale setting and uses the same clip IDs as the original training and validation caches. Those masks are estimates and can disagree with the real silhouette. The higher-resolution supervision comes from these predictions and the labeled stills. The composited movement labels are only at the model resolution. The independent browser test clips stay out of training and checkpoint selection.

We drew 1,536 fixed camera locations per clip and 1,920 per portrait. One third target large label changes, or fractional labels on stills. Half target ambiguous predictions. The remaining sixth are uniform. Sampling uses replacement and falls back to the entire image for empty categories. There were 333,312 adjacent pairs from labeled movement, 184,320 from cameras and 307,200 individual portrait samples before discarding locations where both corrections were negligible. A portrait uses identical copies for both positions in a pair and no temporal penalty.

The [trainer](local17.py) runs 900 steps of Adam with 4,096 examples per step. The learning rate decays from 0.008 to 0.0008 on a cosine schedule. Each five steps include two labeled video batches, one webcam batch and two portrait batches. Training penalizes absolute and squared opacity errors, increases weight for rapid changes and adds a penalty for changing residual error between adjacent frames. Balanced, Crisp, Sparse and Guard penalize errors on near-opaque and near-transparent labels more heavily. We evaluated checkpoints every 150 steps and chose one per fit by combining errors across validation domains, including motion, stability and errors on foreground and background.

## Results on validation data

Lower errors are better. All errors are in opacity percentage points. Fast measures the second frame at positions where opacity changes by at least 64/255. Stable measures the absolute change in residual error where label opacity changes by at most 2/255. These columns use the mixed sample, which overrepresents difficult locations. The final column instead estimates coverage on the uniform subset of the labeled clips. It counts locations above the threshold, before fading in the correction.

| Fit | Parameters | Threshold | Fast labeled | Stable labeled | Fast webcam | Stable webcam | Labeled coverage |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Guided | 0 | | 19.83 | 7.94 | 17.85 | 1.14 | |
| Existing detail | 81 | | 18.76 | 7.83 | 17.63 | 1.03 | |
| Tiny | 113 | 0.045 | 17.14 | 7.77 | 16.83 | 1.02 | 33.4% |
| Motion | 481 | 0.045 | 15.28 | 7.73 | 16.20 | 1.06 | 33.4% |
| Detail | 1,097 | 0.035 | 15.28 | 7.63 | 15.91 | 1.10 | 47.0% |
| Careful | 217 | 0.070 | 17.51 | 7.67 | 16.60 | 0.99 | 23.3% |
| Rapid | 481 | 0.055 | 14.83 | 7.83 | 16.02 | 1.17 | 28.1% |
| Balanced | 481 | 0.065 | 16.93 | 7.66 | 17.76 | 0.86 | 24.8% |
| Crisp | 417 | 0.075 | 17.70 | 7.70 | 17.35 | 0.91 | 22.0% |
| Sparse | 145 | 0.100 | 17.57 | 7.72 | 17.02 | 1.00 | 17.2% |
| Guard | 737 | 0.070 | 17.43 | 7.68 | 17.79 | 0.87 | 23.3% |

Rapid reduced the mixed-sample fast error on labeled clips by 21%. Its mean error on the uniform subset increased from 6.274 to 6.356. Balanced reduced that mean to 6.266 and kept the webcam reference more stable. The uniform subsets are small and adjacent measurements are correlated. The [full validation data](local17-validation.csv) contains both subsets, selected checkpoints and separate measurements for fractional labels and nearly opaque or transparent regions.

## Reproduction

Use the [joint training setup](joint.md) and [uncertainty fit](uncertainty16.md). Keep the training cache outside the served site. The following commands run from the meet directory with HD pointing to that cache. Use the webcam Python environment for the first command and the PyTorch environment for the remaining Python commands. The [check](local17-check.py) compares both orientations of the risk map against the earlier estimator, checks guidance at texel centers and evaluates the serialized fits. If changing an input, start with a fresh round17/local cache. The data builder reuses existing arrays.

~~~powershell
python -B benchmarks/hd/local17-camera.py $env:HD
python -B benchmarks/hd/local17-data.py $env:HD
python -B benchmarks/hd/local17.py $env:HD
python -B benchmarks/hd/local17-check.py $env:HD
node --test benchmarks/hd/local17.test.mjs
~~~

The training files, exported weights and images remain in private research storage. The [dataset terms](real-motion.md#data-and-separation) include noncommercial restrictions.
