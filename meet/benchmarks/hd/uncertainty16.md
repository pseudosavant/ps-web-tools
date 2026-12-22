# Locating segmentation errors

The question is whether a cheap estimator can find regions where a more expensive mask would help. A useful estimator should find some mistakes even where the model already claims nearly perfect confidence. The [CPU replay](uncertainty16-evaluate.py) tests that prediction separately from the [dual-resolution renderer](dual16.js), which also depends on movement and the age of its last high-resolution result.

## Training

The [trainer](uncertainty16.py) uses the [joint training cache](joint.md) with the original Small encoder and HD decoder. It samples 2,048 distinct locations per training frame, yielding 770,048 examples across 248 labeled motion frames and 128 webcam frames. The latter use [offline RVM predictions](webcam.md). Separate validation sequences contain 48 labeled and 32 webcam frames. We sample 8,192 points per frame for validation and testing. Repeated frames and nearby points are correlated.

Each estimator takes the current alpha and twice its distance to the nearer endpoint. One to three four-neighbor rings at distances 3, 14 and 54 coarse pixels supply context. The four features per ring are mean signed opacity difference, maximum absolute opacity difference, mean signed opacity difference weighted by color similarity, and clipped total color difference energy. Larger rings can reach outside a hole that the immediate neighborhood treats as background.

The compact [GLSL generator](uncertainty16.js) supports each learned variant. All fits use a single ReLU hidden layer and a sigmoid score. Training runs ten epochs of Adam with batch size 8,192. The learning rate starts at 0.015 and drops to 0.004 after seven epochs. The loss is binary cross entropy with continuous targets. These scores rank risk. They are not calibrated probabilities.

| Name | Inputs | Purpose |
| --- | --- | --- |
| ambiguity | 1 | Rank by twice the distance to the nearer opacity endpoint |
| span | 13 taps | Add peak differences from the three rings with weights 0.5, 0.25 and 0.125 |
| local | 5 taps | One ring, 8 hidden units, target absolute opacity error |
| medium | 9 taps | Two rings, 12 hidden units, same target |
| uncertainty | 13 taps | Three rings, 12 hidden units, same target |
| hard | 13 taps | Three rings, 12 units, 60% absolute error and 40% indicator for error above 0.5 |
| shift | 13 taps | Three rings, 8 hidden units, omit camera position and balance video domains |
| hybrid | 13 taps | Add one quarter of span to shift and clamp to one |
| gain | 13 taps | Train on the improvement available from XL on still images |

The first four learned variants use horizontal distance from the center and vertical position. Webcam errors have a weight of 0.45. Shift and hybrid omit these position features, weight each video domain inversely to its frame count and boost features at ambiguous pixels by up to 60%. The gain fit uses this same boost and no camera position. It uses 4,096 points in each of 160 training portraits. Its target is the positive part of the difference between HD absolute error and XL absolute error.

## Error capture on independent video

The 22 labeled test clips and four separate [webcam recordings](webcam.md) use the first eight frames per clip as in the [previous test](MULTI.md). We downsampled the source frames and references to 640 × 384 with Pillow bilinear filtering. The CPU [encoder](encoder16.py) and HD decoder produce a fresh prediction per frame, before temporal correction. The webcam scores measure disagreement with another model. The labeled motion set provides stronger evidence of true error. The webcam points in this experiment are random and independent of the earlier 288 hand-selected patches.

For each frame we take the highest-ranked 20% of sampled locations. Error capture is the percentage of all absolute opacity error found at the selected points. Severe capture is the percentage of errors of at least 0.5 at points where the predicted opacity was below 0.01 or above 0.99. Higher is better. There were 30,223 such errors across 1,441,792 labeled samples, and 3,076 across 262,144 webcam samples. We aggregate error sums and counts across frames. Ties use the random sampling order.

| Map | Labeled error | Labeled severe | Webcam error | Webcam severe |
| --- | ---: | ---: | ---: | ---: |
| Ambiguity | 61.40 | 41.20 | 75.27 | 54.16 |
| Span | 62.47 | 44.49 | 83.58 | 72.85 |
| Local | 52.57 | 30.23 | 75.53 | 67.36 |
| Medium | 61.70 | 44.50 | 76.58 | 67.49 |
| Uncertainty | 57.12 | 39.99 | 72.36 | 68.56 |
| Hard | 55.80 | 39.44 | 71.49 | 67.49 |
| Shift | 65.90 | 49.26 | 74.24 | 60.08 |
| Hybrid | 64.49 | 46.61 | 78.67 | 64.86 |
| Gain | 61.20 | 41.99 | 72.83 | 50.68 |

The hybrid map was the balanced choice. At a 30% budget it found 77.17% of total error and 65.47% of severe misses on labeled motion. Ambiguity found 66.51% and 48.96%. At a 10% budget the simple ambiguity test found slightly more total error. The purely analytic span score did particularly well on webcam clips. A learned score needs comparison with both baselines.

The [full measurements](uncertainty16.csv) also compare fixed thresholds estimated on training scores. These allow more work on difficult frames. At the nominal 20% threshold the hybrid score covered 21.19% of labeled points and found 70.87% of their error. A threshold can be a poor budget control for near-binary outputs. For example, the ambiguity threshold reaches zero and selects all points when enough training predictions are saturated.

## What XL might recover

The [portrait cache](DISTILLATION.md) includes XL predictions. We simulated replacing HD estimates with the corresponding XL values on only the selected points. All three masks, including the human reference, were compared on the same 640 × 384 or 384 × 640 grid. The 20 validation portraits contributed 163,840 samples. Lower mean absolute opacity error is better.

| Choice at 20% per image | Error in percentage points |
| --- | ---: |
| HD alone | 0.8270 |
| Ambiguity | 0.5318 |
| Hybrid | 0.5292 |
| Gain | 0.5224 |
| Shift | 0.5032 |
| XL everywhere | 0.4673 |

Shift recovered about 90% of the HD to XL gap on these samples. This experiment assumes a fresh XL mask already exists. It gives no speedup estimate. Computing 20% of arbitrary output pixels would still require context and shared features. The [browser experiment](dual16.js) uses an older XL mask with additional correspondence checks, which can produce very different results.

## Quarter-resolution risk map

The [grid replay](uncertainty16-grid.py) samples the HD result at the centers of 4 × 4 blocks. At 160 × 96, computing each score takes 15,360 evaluations per frame, down from 245,760. We simulated storing a single priority value at each point as UNORM8 or FP16. Bilinear interpolation brings that surface back to the sample positions. [Grid measurements](uncertainty16-grid.csv) use the same points as the full-size test. The 20% budget results follow.

| Map | Storage | Labeled error captured | Labeled severe captured | Webcam error captured | Webcam severe captured |
| --- | --- | ---: | ---: | ---: | ---: |
| Ambiguity | 8-bit | 58.74 | 37.32 | 73.74 | 52.05 |
| Span | 8-bit | 61.81 | 43.41 | 81.71 | 69.05 |
| Shift | 8-bit | 66.42 | 49.96 | 76.43 | 62.48 |
| Hybrid | 8-bit | 64.65 | 46.88 | 79.71 | 66.74 |
| Hybrid | FP16 | 64.63 | 46.86 | 79.68 | 66.68 |

Among labeled points with reference opacity below 1% or above 99%, 2.74% had error of at least 0.5. The rate was 8.99% inside the top fifth of the 8-bit hybrid map and 1.32% outside. When restricting by predicted opacity instead, the rates were 2.18% overall, 6.09% inside and 1.39% outside. These are empirical frequencies for sampled points on these clips. A low priority can still hide a large mistake.

The browser uses a soft priority. We applied the same smoothstep with training cutoffs for the top 30% and top 10% of scores. On labeled clips the 8-bit hybrid field averaged 18.55% priority, with 67.18% of error and 50.68% of severe misses after weighting by priority. On the webcam set the corresponding values were 21.90%, 81.98% and 70.01%. These three columns describe the entire soft map. They repeat across rows with different hard thresholds.

The 8-bit map retained the signal on these examples. A single-channel R8 surface would store 15 KiB per map, compared with 60 KiB for RGBA8. This estimates storage only. The CPU replay omits temporal correction, hardware texture interpolation differences, key frame age and color agreement. It does not establish GPU speed or the quality of the final composite.

## Reproduction

Run in `meet/benchmarks/hd` using the Python environment and data from [joint training](joint.md#reproduction) and the [previous study](MULTI.md#reproduction). Point `HD` to the private cache root containing the original `deep` decoder cache, `distill` portraits, the `clips15.json` index and `round15` inputs. Use a fresh output folder whenever changing data, weights or features.

~~~powershell
$out = "$env:HD/round16/uncertain"
python -B uncertainty16.py "$env:HD/round15/joint" $out "$env:HD/deep"
python -B uncertainty16-evaluate.py $env:HD $out
python -B uncertainty16-check.py $out --independent
python -B uncertainty16-grid.py $env:HD $out
node --test uncertainty16.test.mjs
~~~

The [scorer](uncertainty16-check.py) writes the two validation sets, independent labeled trials, independent webcam trials and portraits under the labels `VRM`, `webcam`, `test`, `testcam` and `portrait`. The residual column is the mean absolute error left if an oracle corrected every selected location. The mixed column uses the actual cached XL values and exists only for portraits. Neither estimate models motion. The browser reports are the appropriate tests of end-to-end effects.
