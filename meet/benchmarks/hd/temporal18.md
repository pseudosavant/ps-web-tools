# Learning with the previous mask

The [first staged fits](staged18.md) improved trailing opacity but increased fast motion error against the webcam references. We tested whether the correction can tell a newly arriving hand from an edge that was already present. All models use the same recurrent decoder. The experiment compares seven pairs with and without additional previous-frame inputs in the correction itself.

## Extra inputs

The existing coarse history alternates between two RGBA textures. During correction both are available. We sample the previous one at the same location as the current one. On the first frame, on reset, on a size change, after a time gap of 125 ms or longer, or if time fails to advance, we substitute the current mask. A static pixel therefore supplies eight zeros. The temporal features add one filtered texture lookup per active fragment and eight inputs to the hidden layer. There is no additional render pass or new texture allocation. The [WebGL experiment](temporal18.mjs) uses the otherwise idle background texture slot during the intermediate draw.

The first four inputs are the signed opacity difference scaled by four and clipped to ±1, its magnitude, the maximum absolute color change scaled by twelve and capped at one, and the product of signed difference and color change. The next three use the color and opacity samples already gathered at radii 1.5, 3.75 and 10. Each projects the RGB change onto the local covariance between color and opacity, divides by the sum of color variances plus 0.004, scales by four and clips to ±1. This estimates the change in opacity suggested by a change in color. Two-ring models set the third projection to zero. The last feature is the squared color change scaled by 30 and capped at one.

The [feature extractor](temporal18-data.py) replays the staged training and validation clips at the same camera positions. It checks the bilinear coarse value and all three opacity ranges against the original stored rows. Training and evaluation use adjacent frames, even across a large color change. The existing coarse estimator still resets at detected scene cuts. The added features use time and renderer resets, so a sudden scene change at normal cadence may still affect one frame. Stills always use zero temporal features.

The export records one extra ring in the model shape when `temporal18` is true. The shader generator replaces this final ring with the eight new features. The correction bounds and maximum range still consider only physical samples.

## Paired fits

The [trainer](temporal18.py) uses 750 updates of Adam on the same three sources and sampling sequence as the first staged study. Each pair shares initial spatial weights, camera locations, minibatch order, learning rates and loss terms. The previous-frame weights start at zero. Every pair consumes the same random numbers, even when the temporal features are disabled. We randomly clear these inputs for 10% of training tracks to model resets. There is no random masking during validation.

| Pair | Change from the earlier row |
| --- | --- |
| Base | Initialize from frozen Rapid and retain its loss |
| Edge | Increase weight by 125% on fractional labels. Add an equal penalty to missing opacity on entry and lingering opacity on exit. Increase the quiet-region weight |
| Small | Add a missing-foreground penalty in clips with less than 32% mean coverage and at locations with limited support in the second ring |
| Guard | Add a cost for increasing absolute error or stable residual variation relative to the frozen Rapid prediction |
| Quiet | Increase the stable and near-binary penalties and reduce the relative weight of partial labels and rapid change |
| Mini | Use the Small loss with two rings and eight hidden units initialized from scratch |
| Mid | Use the same two rings and twelve hidden units |

Mean foreground coverage comes from the uniform eighth of each clip. Thin foreground here means a target of at least 128 of 255 with less than 50% surrounding support in the second ring. It can include a hand, a strand or a missed region inside a larger object. It is a diagnostic proxy. The small-foreground measurement uses the same target threshold in clips with under 25% coverage. Both measurements count missing opacity only.

The selection criterion is common to all fits. It places more emphasis on fast changes, flicker and partial opacity than the initial staged study. The webcam contribution is multiplied by 0.65 because those labels are estimates. The previous beta's frozen Motion, Rapid and Balanced predictions and the first staged study's Rapid and Swift predictions are controls. The trainer uses no held-out labels or XL predictions.

The [input ablation](temporal18-effects.py) replays the selected coefficients without retraining. It separately clears all temporal features, turns off the color projections, removes the signed and absolute opacity change and its interaction with RGB change, or clears temporal input on every fourth frame. Only the correction inputs change. The coarse filter still sees every frame. This is a sensitivity check. It does not estimate the effect of dropping actual video frames.

## Results on the validation tracks

The two-thread run spent 70 seconds preparing the new features and 127 seconds fitting 14 candidates and replaying five controls. The complete sequence took 249 seconds including checks. These timings measure offline training. Browser measurements are necessary to determine frame cost.

Lower errors are better. Units are opacity percentage points using the [same definitions and sampled tracks](staged18.md#what-changed-on-validation-clips). The first eight error columns use the six labeled clips. The last two use the two webcam references. Partial labels are between 6 and 249 inclusive. The three prior rows reuse frozen beta 17 weights. Rapid and Swift are the original staged retraining controls. Rows beginning with now and time are the matched pairs.

| Fit | Weights and biases | Uniform | Fast | Stable | Entry | Trail | Partial | Thin | Small | Webcam fast | Webcam stable |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| prior-rapid | 481 | 5.65 | 17.77 | 6.64 | 13.73 | 13.82 | 22.83 | 67.76 | 38.78 | 16.25 | 2.00 |
| prior-motion | 481 | 5.60 | 18.08 | 6.59 | 13.51 | 14.29 | 23.37 | 68.81 | 38.31 | 16.49 | 1.80 |
| prior-balanced | 481 | 5.52 | 18.88 | 6.52 | 14.01 | 14.31 | 24.50 | 71.84 | 37.80 | 17.67 | 1.31 |
| rapid | 481 | 5.59 | 17.95 | 6.71 | 13.55 | 12.98 | 23.74 | 69.02 | 37.09 | 17.81 | 1.62 |
| swift | 481 | 5.51 | 18.65 | 6.58 | 13.34 | 13.44 | 24.92 | 71.32 | 36.66 | 19.20 | 1.22 |
| now-base | 481 | 5.54 | 17.79 | 6.71 | 13.16 | 13.01 | 23.39 | 68.91 | 37.36 | 17.85 | 1.63 |
| time-base | 609 | 5.55 | 17.58 | 6.43 | 12.73 | 13.14 | 23.42 | 68.53 | 36.74 | 17.07 | 1.59 |
| now-edge | 481 | 5.68 | 17.52 | 6.70 | 13.31 | 13.32 | 22.55 | 66.90 | 38.25 | 16.59 | 2.03 |
| time-edge | 609 | 5.70 | 17.25 | 6.42 | 12.83 | 13.02 | 22.58 | 66.76 | 37.82 | 16.26 | 2.05 |
| now-small | 481 | 5.77 | 17.51 | 6.68 | 11.45 | 15.18 | 22.32 | 62.91 | 34.89 | 17.03 | 2.37 |
| time-small | 609 | 5.76 | 17.31 | 6.41 | 11.26 | 14.90 | 22.37 | 62.90 | 34.66 | 16.58 | 2.33 |
| now-guard | 481 | 5.68 | 17.67 | 6.63 | 13.20 | 14.15 | 22.61 | 66.68 | 38.05 | 16.28 | 2.05 |
| time-guard | 609 | 5.70 | 17.34 | 6.47 | 11.92 | 14.30 | 22.55 | 66.10 | 37.77 | 16.46 | 2.04 |
| now-quiet | 481 | 5.62 | 17.79 | 6.60 | 12.86 | 14.25 | 22.83 | 66.99 | 37.01 | 16.78 | 1.92 |
| time-quiet | 609 | 5.61 | 17.83 | 6.22 | 12.65 | 14.40 | 22.90 | 66.87 | 36.99 | 16.88 | 1.79 |
| now-mini | 177 | 5.59 | 18.05 | 6.76 | 12.46 | 15.03 | 23.04 | 64.46 | 34.73 | 17.11 | 2.22 |
| time-mini | 241 | 5.58 | 18.04 | 6.51 | 12.59 | 14.46 | 23.35 | 65.54 | 35.67 | 16.53 | 2.02 |
| now-mid | 265 | 5.57 | 18.18 | 6.74 | 13.08 | 14.62 | 23.10 | 65.83 | 35.95 | 16.96 | 2.12 |
| time-mid | 361 | 5.57 | 17.78 | 6.46 | 12.63 | 14.02 | 23.29 | 65.77 | 35.99 | 16.58 | 2.05 |

* Time-base had the best combined selection score. Relative to now-base, labeled fast error fell from 17.79 to 17.58, stable error fell from 6.71 to 6.43 and webcam fast error fell from 17.85 to 17.07. The frozen Rapid fit still scored better on webcam motion.
* Time-edge had the lowest fast error on labeled video. Compared with prior Motion, it improved fast error, stable variation, entry, trail and the difficult foreground estimates. The uniform and webcam stable errors increased. The goals pull in different directions.
* Time-small retained the most thin foreground and had the least entry loss on the labeled samples. This came at a cost on exit. Webcam trail error rose from 7.62 with time-edge to 9.57 with time-small. Increasing the cost of foreground loss alone risks keeping a moving silhouette too long.
* Time-mid used two physical rings and 361 parameters. It improved both fast and stable errors relative to now-mid on both video sources. The 241-parameter time-mini fit helped webcam motion and stable edges but barely moved labeled fast error.

### What the previous frame contributes

Wins count clips where fast error is strictly lower than the matched current-frame fit. Neighboring positions are correlated. Six short labeled sequences and two webcam clips cannot establish a population-wide result.

| Fit | Temporal inputs | Fast | Stable | Clips won | Webcam fast | Webcam stable | Webcams won |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| time-base | All | 17.58 | 6.43 | 5/6 | 17.07 | 1.59 | 2/2 |
| time-base | None | 17.96 | 6.68 | 2/6 | 18.39 | 1.58 | 0/2 |
| time-base | Without projections | 17.99 | 6.36 | 2/6 | 16.88 | 1.56 | 2/2 |
| time-base | Without opacity change | 17.59 | 6.80 | 4/6 | 17.63 | 1.69 | 2/2 |
| time-base | Reset every fourth frame | 17.71 | 6.53 | 3/6 | 17.57 | 1.57 | 2/2 |
| time-edge | All | 17.25 | 6.42 | 4/6 | 16.26 | 2.05 | 2/2 |
| time-edge | None | 17.64 | 6.66 | 2/6 | 16.89 | 2.00 | 0/2 |
| time-edge | Without projections | 17.72 | 6.34 | 1/6 | 16.02 | 2.01 | 2/2 |
| time-edge | Without opacity change | 17.31 | 6.78 | 4/6 | 16.53 | 2.13 | 1/2 |
| time-edge | Reset every fourth frame | 17.36 | 6.52 | 4/6 | 16.51 | 2.00 | 2/2 |
| time-mid | All | 17.78 | 6.46 | 4/6 | 16.58 | 2.05 | 2/2 |
| time-mid | None | 18.24 | 6.72 | 2/6 | 17.11 | 2.13 | 0/2 |
| time-mid | Without projections | 18.16 | 6.37 | 2/6 | 16.37 | 2.03 | 2/2 |
| time-mid | Without opacity change | 17.87 | 6.86 | 4/6 | 16.90 | 2.24 | 2/2 |
| time-mid | Reset every fourth frame | 17.90 | 6.58 | 3/6 | 16.81 | 2.03 | 2/2 |

Without color projections, time-edge's labeled fast error rose from 17.25 to 17.72. Without the opacity-change features, its stable error rose from 6.42 to 6.78. These features have different roles. The projected change helped motion on labeled video but increased the webcam error slightly. Clearing temporal inputs every fourth frame preserved part of the improvement. The occasional gains in stability after removing projections also suggest testing a smaller temporal input set.

## Reproduction

Use the [staged training setup](staged18.md#reproduction) and the same private HD root. Keep the fitted weights and all cached source data outside the served application. The [checks](temporal18-check.py) include an independent scalar implementation of the shader geometry, verification of identical initial weights in each pair, validation rows for all models, independent NumPy reconstruction of exported predictions and GLSL generation.

~~~powershell
python -B benchmarks/hd/temporal18-check.py $env:HD --before-fit
python -B benchmarks/hd/temporal18-data.py $env:HD
python -B benchmarks/hd/temporal18.py $env:HD
python -B benchmarks/hd/temporal18-check.py $env:HD
python -B benchmarks/hd/temporal18-effects.py $env:HD
node --test benchmarks/hd/temporal18.test.mjs
~~~
