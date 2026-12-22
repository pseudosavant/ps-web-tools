# Camera-resolution correction for moving subjects

**Room to Meet beta 17** · December 21–22, 2026 · Ryzen 5 5500U · Integrated Radeon graphics

**The 960 × 576 Motion correction delivered 29.65 and 29.76 displayed fps at 1080p.** On eight screened 1080p clips its error on moving pixels was 22.68 opacity points against 25.30 for XL. Whole-frame error was 2.45 against 1.44. One chessboard scene accounts for most of that gap. With the two smallest subjects excluded, whole-frame error was 1.67 against 1.48. The result is promising for movement, but still short of consistent XL quality.

We trained nine spatial corrections and three networks for deciding when to reuse an older XL mask. The strongest next candidate is a spatial correction at the intermediate resolution. It uses the learned uncertainty map to avoid expensive calculations in low-risk areas and uses the original camera pixels to finish the 1080p picture.

**Beta 17 ships the four WebGPU resize fusions.** They saved 2.19 MiB at 448 × 256, reduced segmentation time by 12–21% across three graph tests and matched the earlier output across 72 inputs. The trained models remain research experiments. The public camera defaults and model downloads are unchanged.

![Native 1080p opacity accuracy and displayed frame rate](measurements/quality17.svg)

The plot uses the [supplementary motion test](#what-happens-as-the-subject-moves-in-and-out) with 192 labeled full-HD frames per model. Call rates are from [initial VP8 trials](#end-to-end-playback) on a separate webcam recording. The tables below include the earlier 96-frame comparison and a check on subject size.

The study separates three decisions. The first is which mask handles movement most accurately. The second is which optimizations save time and storage without changing that mask. The third is how many finished frames reach the other participant. A strong result on one measure does not guarantee the others.

## How the comparisons ran

All timings used Edge 159.0.4402.55 on one Ryzen 5 5500U laptop with integrated Radeon graphics (164C, driver 31.0.21923.11000). All video scoring runs are untimed. The worker and call tests ran separately. Both ends of the call share the integrated GPU. A 30 fps source provides 33.33 ms between frames. Processing stages overlap. Their durations cannot simply be added.

The [first-stage models](STUDY16.md) are Small at 448 × 256, HD at 640 × 384 and XL at 1280 × 768. Scale means HD with the experimental encoder trained on smaller subjects. Pyramid denotes the earlier multiresolution correction. These are internal mask sizes. The worker and end-to-end tests all output 1920 × 1080. The branches with new training data remain private research models because the [video material](real-motion.md) includes noncommercial data. The source code, training recipes and numerical results can be inspected here. The website does not serve training media or new fitted coefficients.

The [mask evaluator](video.js) replays consecutive frames with their original timestamps. It resets history between clips and scores the resulting opacity at the size of the input video. Each clip receives equal weight. Scores are mean absolute errors in opacity percentage points. Lower is better.

- **Edge** covers a 12-pixel band on each side of the contour at 720p, or 18 pixels at 1080p.
- **Fast** measures opacity error at edges where the label changes by at least 64/255 between consecutive frames. **Stable** measures change in the prediction error on edges where the label changes by at most 2/255. This is a measure of flicker.
- **Whole** covers every pixel. **Excess** is background kept in focus. **Missing** is lost foreground. The last two measure nearly opaque or transparent regions outside the edge band.

The [aggregate scores](measurements/video17.csv), [scene scores](measurements/scenes17.csv) and [pair comparisons](measurements/pairs17.csv) include more detail. Paired differences use the same clips for both models. The low and high values show how much the mean difference moves when omitting one clip at a time.

## Current-frame correction at camera resolution

The [training report](local17.md) covers nine fitted models, their receptive fields, the [validation scores](local17-validation.csv) and the training procedure. The HD model and the beta 16 uncertainty estimator stay fixed. The [new GPU pass](correction17.js) computes a single-channel risk map at a quarter of each model dimension, 160 × 96 for HD. In the final composite, the [correction network](local17.js) uses full-resolution color and neighborhoods of the coarse mask. A smooth threshold controls how much it can change the mask. The risk map and the resulting opacity stay on the GPU. Conditional execution avoids some work on easy pixels, though a group of GPU threads can still execute both branches.

The first comparison uses the first eight frames of the same 22 labeled 720p clips used for beta 16. These examples were excluded from training. Repeated comparisons on these clips can favor the selected models. XL is the quality reference. Every score in this section is measured against the labels, including the score for XL.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 9.754 | 20.078 | 2.411 | 3.152 | 2.232 | 4.320 |
| HD, Tiny | 9.708 | 19.107 | 2.448 | 3.144 | 2.230 | 4.314 |
| HD, Motion | 10.018 | 18.318 | 2.671 | 3.174 | 2.212 | 4.407 |
| HD, Detail | 10.130 | 18.238 | 2.719 | 3.255 | 2.207 | 4.858 |
| HD, Careful | 9.898 | 19.381 | 2.448 | 3.144 | 2.211 | 4.298 |
| HD, Rapid | 10.242 | 17.962 | 2.870 | 3.217 | 2.214 | 4.513 |
| HD, Motion, 1.5× | 10.037 | 18.335 | 2.629 | 3.175 | 2.210 | 4.408 |
| HD, Motion, Dense | 10.018 | 18.302 | 2.672 | 3.174 | 2.211 | 4.408 |
| HD, Balanced | 9.600 | 19.406 | 2.341 | 3.104 | 2.184 | 4.328 |
| HD, Sparse | 9.758 | 19.470 | 2.426 | 3.142 | 2.228 | 4.285 |
| Scale HD, Balanced | 9.315 | 19.352 | 2.191 | 3.005 | 2.211 | 2.970 |
| Scale HD, Sparse | 9.480 | 19.377 | 2.279 | 3.043 | 2.253 | 2.951 |
| HD, Crisp | 9.697 | 19.672 | 2.359 | 3.120 | 2.204 | 4.296 |
| HD, Guard | 9.610 | 19.603 | 2.316 | 3.103 | 2.192 | 4.309 |
| Small, Tiny | 11.949 | 23.328 | 2.869 | 2.836 | 1.255 | 5.028 |
| Small, Motion | 12.168 | 21.898 | 3.118 | 2.909 | 1.303 | 5.169 |

The two Small rows apply HD-trained corrections to a lower-resolution mask. This checks whether the same weights transfer between sizes.

**1.5×** computes a 960 × 576 corrected matte with camera color in an RGBA8 texture and applies guided reconstruction at display resolution. **Dense** removes the early risk exit and the fade. **Raised threshold** scales the threshold by 1.8. **Half strength** halves the final opacity correction.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD, Motion, half strength | 9.930 | 18.731 | 2.477 | 3.170 | 2.228 | 4.365 |
| HD, Motion, raised threshold | 9.981 | 18.403 | 2.642 | 3.165 | 2.208 | 4.393 |
| HD, Detail, 1.5× | 10.140 | 18.195 | 2.663 | 3.253 | 2.201 | 4.860 |
| HD, Careful, 1.5× | 9.930 | 19.322 | 2.438 | 3.147 | 2.211 | 4.297 |

Motion at camera resolution measured 18.318 on fast edges. Running it densely changed this to 18.302. Raising the risk threshold gave 18.403. The extra work of running it everywhere made little difference to this measure. Half strength gave 18.731 and brought the stable-edge error down from 2.6715 to 2.477.

Rapid improved fast edges in 20 of 22 clips compared with HD. It also increased flicker in 21 clips. Balanced gave smaller motion gains in 17 clips. It reduced flicker in 14 and whole-frame error in 18. Each of these mean changes kept its sign when we dropped any one clip.

### Changing the first-stage encoder

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Scale HD | 9.458 | 19.967 | 2.274 | 3.050 | 2.256 | 2.974 |
| Scale HD + pyramid | 9.298 | 19.820 | 2.137 | 3.012 | 2.235 | 2.944 |
| Scale HD, Motion | 9.734 | 18.192 | 2.533 | 3.074 | 2.237 | 3.046 |
| Scale HD, Careful | 9.616 | 19.287 | 2.297 | 3.046 | 2.237 | 2.958 |
| Scale HD, Motion, 1.5× | 9.752 | 18.207 | 2.490 | 3.074 | 2.235 | 3.047 |
| Scale HD, Detail | 9.839 | 18.146 | 2.566 | 3.157 | 2.234 | 3.515 |
| Scale HD, Rapid | 9.957 | 17.821 | 2.740 | 3.115 | 2.239 | 3.138 |
| Scale HD, Tiny | 9.425 | 19.014 | 2.307 | 3.044 | 2.255 | 2.967 |

The Scale encoder with Rapid improved fast-edge error from 19.967 to 17.821. Whole-frame error rose from 3.050 to 3.115, and stationary-edge flicker rose from 2.274 to 2.740. Scale with Tiny had smaller gains on motion and slightly improved whole-frame error. Neither matched XL on the full image.

## Can a network recognize stale detail?

A second [training experiment](gate17.py) predicts how much of an earlier XL mask to keep. On one frame out of four we replace HD with XL. We store that mask and its camera color. For the intervening frames the [temporal gate](gate17.js) mixes current HD and previous XL opacity. It examines the current and earlier masks, the uncertainty estimate, reference age, color changes and local disagreement at one to three radii. Only the current frame provides the colors shown to the user. A reference expires after 250 ms. See the [renderer](dual16.js) and the [original comparison](STUDY16.md#dual-resolution-video).

The training cache includes 114 XL predictions computed in Edge on consecutive groups of four in the existing motion and webcam splits. The renderer used a 1280 × 768 internal model and averaged 2 × 2 output blocks onto the 640 × 384 training grid. It cannot recover genuine HD reference detail from these lower-resolution inputs. The trainer sampled 721,920 positions for fitting and 153,600 for validation. It drew equal counts from fast changes, large disagreement, elevated uncertainty and unrestricted positions, with a uniform fallback for empty categories. Each network trained with Adam for 16 epochs. Validation selected the first epoch for all three networks.

| Sampled validation error | All | Fast | Nearly static | Webcam |
| --- | ---: | ---: | ---: | ---: |
| Current HD alone | 17.803 | 18.693 | 16.618 | 10.508 |
| Reuse previous XL alone | 26.191 | 59.248 | 12.645 | 27.914 |
| Tiny gate | 16.222 | 18.482 | 14.181 | 11.076 |
| Motion gate | 16.108 | 18.239 | 14.164 | 10.908 |
| Wide gate | 16.168 | 18.301 | 14.179 | 10.993 |

These [sampled validation errors](gate17.csv) use the raw decoder before temporal correction. Nearly static here measures absolute opacity error on a selected subset. The browser's Stable column measures temporal variation. The latter captures the visible penalty of switching between two different model outputs.

The sampling scheme deliberately overrepresents difficult positions. The learned temporal gate improved sampled error over current HD but still fell short of simply applying the latest XL estimate on nearly static positions. It also regressed on the webcam validation subset. This was a sign to test it on complete frames before making any release decision.

### Browser results with periodic XL

Each of these trials uses the learned R8 uncertainty map. **Search** tries eight nearby matches. **Strict** rejects large color differences without searching. Tiny, Motion and Wide gates replace that analytical decision. **Raised threshold** for a temporal gate skips interpolation if both risk and opacity disagreement fall below 0.075. Small and eight-frame schedules extrapolate beyond the resolution and ages used to train the gate.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 9.754 | 20.078 | 2.411 | 3.152 | 2.232 | 4.320 |
| XL | 8.415 | 20.372 | 1.752 | 2.138 | 1.234 | 2.059 |
| HD, XL every 4, search | 9.047 | 22.270 | 1.961 | 2.267 | 1.380 | 2.102 |
| HD, XL every 4, strict | 8.939 | 20.950 | 2.179 | 2.428 | 1.630 | 2.250 |
| HD, XL every 4, Tiny gate | 9.118 | 20.596 | 2.861 | 2.643 | 1.829 | 2.675 |
| HD, XL every 4, Motion gate | 9.210 | 20.434 | 3.029 | 2.672 | 1.871 | 2.661 |
| HD, XL every 4, Wide gate | 9.259 | 20.614 | 3.004 | 2.666 | 1.870 | 2.626 |
| HD, XL every 4, Motion gate, raised threshold | 9.210 | 20.434 | 3.029 | 2.672 | 1.871 | 2.661 |
| Scale HD, XL every 4, Motion gate | 9.119 | 20.351 | 2.970 | 2.627 | 1.870 | 2.365 |
| Small, XL every 4, Motion gate | 10.718 | 24.208 | 3.849 | 2.514 | 1.226 | 3.361 |
| HD, XL every 8, Motion gate | 9.471 | 20.331 | 2.515 | 2.862 | 2.045 | 3.052 |
| HD, XL 1024 every 4, Motion gate | 9.452 | 20.542 | 3.119 | 2.681 | 1.882 | 2.730 |

The Motion gate improved fast-edge error from 22.270 for Search to 20.434. It raised whole-frame error from 2.267 to 2.672 and stable-edge error from 1.961 to 3.029. The learned interpolation was too inconsistent across successive model switches.

### Combining spatial and temporal correction

We applied the spatial network to the merged matte and current camera image. This changes the spatial model's input distribution because the fused matte has a different scale. Both the learned gate and the original analytical methods used a four-frame refresh.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD, XL every 4, Motion gate, Motion | 9.163 | 18.912 | 3.180 | 2.601 | 1.693 | 2.922 |
| Small, XL every 4, Motion gate, Motion | 10.668 | 21.641 | 4.133 | 2.498 | 1.145 | 3.664 |
| Scale HD, XL every 4, Motion gate, Motion | 9.066 | 18.833 | 3.093 | 2.556 | 1.699 | 2.506 |
| Scale HD, XL every 4, Motion gate, half strength, Motion | 9.163 | 19.416 | 3.010 | 2.590 | 1.765 | 2.452 |
| Scale HD, XL every 4, strict, Rapid | 8.959 | 18.841 | 2.551 | 2.383 | 1.515 | 2.317 |
| Scale HD, XL every 4, search, Motion | 8.841 | 20.111 | 2.073 | 2.186 | 1.228 | 2.184 |
| Scale HD, XL every 4, strict, Tiny | 8.775 | 20.019 | 2.155 | 2.369 | 1.569 | 2.207 |
| HD, XL every 4, strict, Motion | 8.859 | 19.236 | 2.395 | 2.380 | 1.513 | 2.416 |

The Scale encoder with Search and Motion achieved 2.186 whole-frame error against 2.138 for XL. Fast-edge error fell from 20.372 to 20.111, while stable-edge flicker rose from 1.752 to 2.073. Only 12 of 22 clips saw a fast-edge improvement. Leaving out one clip at a time put the difference with XL between −0.563 and +0.035 points. The small average motion advantage could disappear with a different set of scenes. Switching to Strict with Rapid reduced fast-edge error to 18.841 at a cost to both other metrics. With the learned Motion gate, applying the Motion correction also helped fast edges, but the flicker got worse.

## Independent motion at 1080p

We selected eight more full-HD sequences from a different [VRM-10K shard](https://huggingface.co/datasets/xsourse/VRM-10K/tree/f13afb2a856c96694b89b34d49584d834077c6bd/data). The [selector](native17.py) excludes the training, validation and earlier evaluation video and subject IDs. It takes the first eight eligible clips in shard order, with no model-based selection. These are videos of people moving against composited backgrounds. Each has a labeled foreground matte. We took 12 consecutive frames starting at frame 82 and kept the original 1920 × 1080 pixels. No resizing or cropping was applied to the source video or labels.

Seven of the eight scenes contain fast-changing labels. Clip 59 contributes to stationary and whole-frame scores but has no fast movement. Clip 53 has very few motion samples. **Fast** gives each moving scene equal weight. **Pooled** weights the same errors by the number of qualifying pixels in each scene, so clips with larger movements contribute more. These figures cover a short section of each video and may not predict longer sequences.

| Model | Edge | Fast | Pooled | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 12.053 | 28.599 | 21.973 | 1.624 | 7.104 | 8.241 | 0.051 |
| XL | 19.497 | 30.423 | 23.969 | 1.528 | 6.796 | 7.177 | 25.216 |
| HD, Motion | 12.015 | 25.321 | 20.696 | 1.844 | 7.088 | 8.211 | 0.173 |
| HD, Rapid | 12.139 | 24.175 | 19.761 | 1.994 | 7.087 | 8.197 | 0.305 |
| Scale HD, Tiny | 11.984 | 26.627 | 21.442 | 1.663 | 7.032 | 8.169 | 0.047 |
| Scale HD, Rapid | 12.192 | 24.145 | 20.038 | 1.978 | 7.003 | 8.101 | 0.292 |
| Scale HD, XL every 4, strict, Rapid | 18.384 | 27.325 | 21.323 | 3.312 | 6.767 | 7.244 | 22.058 |
| Scale HD, XL every 4, search, Motion | 19.062 | 29.308 | 24.339 | 2.289 | 6.669 | 7.048 | 23.963 |
| HD, Balanced | 11.756 | 27.294 | 21.924 | 1.633 | 7.069 | 8.204 | 0.057 |
| Scale HD | 12.094 | 28.540 | 22.242 | 1.616 | 7.019 | 8.143 | 0.045 |
| Scale HD, Balanced | 11.805 | 27.257 | 22.268 | 1.628 | 6.989 | 8.114 | 0.052 |
| Scale HD + pyramid | 11.969 | 28.713 | 22.820 | 1.570 | 7.026 | 8.152 | 0.037 |

On inspection, the background footage in videos 52, 53, 57 and 66 contains people outside the foreground labels. A model that keeps them visible can score poorly here. XL also missed almost the entire opaque foreground in videos 51 and 53, with very small people or figures away from the center. Its low variation in clip 51 reflects this failure. The first table includes every selected clip to make those limitations explicit.

Rapid reduced the fast-edge error of HD in all seven moving clips. It reduced error across moving pixels from 21.973 to 19.761 but increased stationary-edge flicker from 1.624 to 1.994. Video 52 supplies about 64% of the fast pixels. The combined Scale, Search and Motion model beat XL on average whole-frame error here, 6.669 against 6.796, while increasing flicker from 1.528 to 2.289. Its pooled motion error of 24.339 was slightly worse than XL at 23.969.

Balanced improved the unweighted HD fast-edge mean from 28.599 to 27.294. It barely changed the pooled score, 21.973 to 21.924. Its benefit was smaller on the pixels that moved the most often.

### What happens as the subject moves in and out?

To isolate lag, we examined the source and mask from frame 28 in a larger pool of disjoint subjects from the same shard. We kept the four scenes from the original eight with no obvious people outside their labels. The other four have a moving full-body figure, several smaller figures, a person against an outdoor background and overlapping subjects with a raised hand. We used only source frames and ground truth for this check. We retained the original comparison above because choosing a second set after inspecting these results is an exploratory test.

We evaluated frames 28 through 51 at 1920 × 1080 for videos 51, 59, 64, 69, 75, 76, 83 and 86. Four scenes also appear in the first table, using different frames. The subjects in the other four videos were unseen. There are 192 frames per model. As in the first comparison, history resets once per scene.

**Entry loss** measures how much opacity is missing where the foreground label increases by at least 64/255. **Trail** measures how much opacity is left over where the label decreases by at least that much. We count only the error in the specified direction and divide by the number of qualifying edge pixels. An overshoot in the opposite direction still counts in Pooled. These are lag indicators. A spatial mistake can also produce either error.

The [summary](measurements/movement17.csv) and [per-scene measurements](measurements/directions17.csv) include the sample counts and raw sums in 8-bit units.

| Model | Edge | Fast | Pooled | Stable | Whole | Entry loss | Trail |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 10.373 | 24.730 | 24.526 | 1.465 | 2.483 | 19.571 | 19.539 |
| XL | 17.661 | 30.336 | 25.304 | 1.869 | 1.439 | 22.296 | 17.579 |
| HD, Motion | 10.111 | 21.204 | 22.378 | 1.737 | 2.445 | 16.994 | 20.006 |
| HD, Rapid | 10.262 | 20.138 | 21.806 | 1.907 | 2.472 | 17.183 | 19.114 |
| HD, Balanced | 10.034 | 23.101 | 23.424 | 1.489 | 2.414 | 17.410 | 20.260 |
| Scale HD, Balanced | 9.829 | 22.868 | 23.336 | 1.355 | 2.426 | 16.872 | 20.642 |
| Scale HD, XL every 4, strict, Rapid | 16.226 | 23.502 | 23.077 | 3.982 | 1.622 | 19.693 | 19.202 |
| Scale HD, XL every 4, search, Motion | 17.340 | 27.047 | 24.264 | 2.655 | 1.549 | 21.644 | 18.621 |
| Small, fused build | 17.009 | 31.249 | 28.587 | 2.508 | 1.913 | 20.355 | 25.400 |
| HD, XL every 4, Motion gate, Motion | 14.172 | 23.281 | 23.122 | 5.916 | 1.697 | 18.959 | 19.515 |
| Scale HD, Rapid | 10.091 | 19.939 | 21.733 | 1.792 | 2.485 | 16.738 | 19.419 |
| HD, Motion, 1.5× | 10.215 | 21.645 | 22.677 | 1.643 | 2.450 | 17.500 | 20.505 |
| Scale HD + pyramid | 10.039 | 24.223 | 24.353 | 1.292 | 2.470 | 17.648 | 21.933 |

There were 698,051 moving pixel samples. Clip 86 contributed about 52% of them. The Motion fit cut pooled error from 24.526 for HD to 22.378, and entry loss from 19.571 to 16.994. It slightly increased trails from 19.539 to 20.006. Rapid reduced both types of lag compared with HD. Its pooled error was 21.806, about 11% below HD, at the cost of 30% more flicker. XL had less trailing foreground at 17.579 but lost more of the entering foreground at 22.296.

The 960 × 576 Motion trial gave up 0.299 pooled points against full-size Motion and improved flicker from 1.737 to 1.643. In video 75, the person moving above a chessboard, its whole-frame error was 9.330 against 1.365 for XL. The difference contributed 0.996 of the 1.011 points separating their eight-scene averages. A high-resolution local correction can improve a moving contour, but has limited power to fix a mistake over an entire large region.

### How much do tiny subjects affect these results?

The first frame of each sequence has 1.32%, 64.94%, 20.28%, 8.21%, 1.36%, 7.49%, 14.31% and 46.40% foreground coverage respectively, computed as mean labeled opacity. XL missed nearly all the opaque foreground in both scenes below 5%, videos 51 and 75. Losing the subject completely can give a low whole-frame error when that person is tiny, and little flicker or trailing opacity. In video 75 HD had 9.57 points of whole-frame error, so it also struggled on that scene.

Here is a [sensitivity check](measurements/sensitivity17.csv) using the other six scenes. We chose this cutoff after seeing the failure. These are the same data with two omissions, and five of the remaining clips contain fast motion.

| Model | Edge | Fast | Pooled | Stable | Whole | Entry loss | Trail |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 9.470 | 22.523 | 24.145 | 1.602 | 1.670 | 18.686 | 19.928 |
| XL | 10.126 | 23.226 | 24.227 | 2.480 | 1.476 | 19.992 | 18.435 |
| HD, Motion | 9.409 | 20.232 | 22.174 | 1.918 | 1.661 | 16.201 | 20.534 |
| HD, Rapid | 9.597 | 19.680 | 21.659 | 2.113 | 1.702 | 16.471 | 19.652 |
| HD, Balanced | 9.253 | 21.143 | 23.093 | 1.606 | 1.630 | 16.478 | 20.734 |
| Scale HD, Balanced | 9.193 | 21.103 | 23.022 | 1.595 | 1.623 | 15.964 | 21.113 |
| Scale HD, XL every 4, strict, Rapid | 10.222 | 20.482 | 22.572 | 3.359 | 1.558 | 18.321 | 19.940 |
| Scale HD, XL every 4, search, Motion | 10.496 | 21.227 | 23.367 | 2.668 | 1.589 | 19.629 | 19.519 |
| Small, fused build | 14.056 | 26.212 | 27.961 | 2.295 | 2.275 | 18.630 | 26.264 |
| HD, XL every 4, Motion gate, Motion | 9.708 | 20.595 | 22.672 | 4.534 | 1.476 | 17.653 | 20.251 |
| Scale HD, Rapid | 9.557 | 19.649 | 21.602 | 2.111 | 1.694 | 16.049 | 19.955 |
| HD, Motion, 1.5× | 9.520 | 20.665 | 22.476 | 1.824 | 1.668 | 16.701 | 21.052 |
| Scale HD + pyramid | 9.369 | 22.262 | 24.011 | 1.538 | 1.640 | 16.744 | 22.392 |

On larger subjects Scale with Balanced cut the pooled moving-edge error from XL's 24.227 to 23.022 and the static variation from 2.480 to 1.595. Whole-frame error was 1.623 against 1.476, a 0.147 point difference. Relative to HD alone it improved the whole-frame score, moving edges and flicker, but trail error went up from 19.928 to 21.113. XL struggled in particular with video 76, which has several separated figures. A good score on this small subset is not a general win over XL.

The combination of the learned Motion gate and spatial Motion achieved the same whole-frame error as XL to three decimals. Its flicker was 4.534 against XL's 2.480. A correction that alternates between two different silhouettes is especially distracting around hands. We would avoid that model switch until a training objective explicitly constrains changes on refresh frames.

### Webcam comparison

The four [Microsoft webcam clips](webcam.md) have 1080p video with real backgrounds. They use an offline Robust Video Matting estimate, which can be wrong. **Spots** scores 288 previously selected patches of opaque foreground and background on 12 frames. We use these clips as an additional test of sensitivity to lighting, clutter and webcam framing.

| Model | Edge | Fast | Stable | Whole | Excess | Missing | Spots |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 10.929 | 18.774 | 0.673 | 2.991 | 1.537 | 0.582 | 4.498 |
| HD, Motion | 10.938 | 18.088 | 0.867 | 3.005 | 1.541 | 0.635 | 4.504 |
| HD, Tiny | 10.604 | 18.192 | 0.690 | 2.961 | 1.543 | 0.591 | 4.508 |
| HD, Balanced | 11.162 | 18.569 | 0.596 | 3.006 | 1.502 | 0.571 | 4.502 |
| HD, Detail | 10.720 | 18.330 | 0.917 | 3.070 | 1.580 | 0.857 | 4.759 |
| HD, Rapid | 11.021 | 17.845 | 1.005 | 3.038 | 1.546 | 0.710 | 4.847 |
| HD, Careful | 10.735 | 18.357 | 0.709 | 2.954 | 1.531 | 0.566 | 4.103 |
| HD, Sparse | 10.750 | 18.570 | 0.663 | 2.960 | 1.539 | 0.557 | 4.216 |
| XL | 11.331 | 18.358 | 0.515 | 2.293 | 0.897 | 0.082 | 2.861 |
| HD, XL every 4, search | 11.289 | 21.536 | 0.928 | 2.411 | 0.998 | 0.182 | 2.612 |
| HD, XL every 4, Tiny gate | 10.552 | 18.350 | 1.019 | 2.463 | 1.092 | 0.334 | 3.170 |
| HD, XL every 4, Motion gate | 10.495 | 18.225 | 1.106 | 2.469 | 1.097 | 0.361 | 3.289 |
| HD, XL every 4, Wide gate | 10.628 | 18.283 | 1.054 | 2.473 | 1.086 | 0.351 | 3.041 |
| HD, XL every 4, Motion gate, Motion | 10.434 | 17.849 | 1.323 | 2.417 | 0.982 | 0.437 | 3.999 |
| Small, XL every 4, Motion gate, Motion | 11.255 | 18.551 | 1.943 | 2.466 | 0.903 | 0.485 | 2.105 |
| Scale HD, XL every 4, Motion gate, Motion | 10.418 | 17.850 | 1.332 | 2.397 | 0.953 | 0.445 | 3.864 |
| Scale HD, Tiny | 10.577 | 18.194 | 0.705 | 2.917 | 1.465 | 0.626 | 4.328 |
| Scale HD, Rapid | 10.993 | 17.840 | 1.018 | 2.991 | 1.463 | 0.744 | 4.719 |
| Scale HD, XL every 4, strict, Rapid | 10.854 | 18.276 | 1.174 | 2.377 | 0.907 | 0.400 | 3.612 |
| Scale HD, XL every 4, search, Motion | 11.047 | 20.351 | 1.088 | 2.324 | 0.895 | 0.249 | 3.071 |

Rapid reduced fast-edge disagreement from 18.774 to 17.845, but raised stable-edge error from 0.673 to 1.005. Balanced reduced the latter to 0.596, with slightly more whole-frame disagreement. Careful was more consistent across these webcam measurements than the movement-focused fits. The gate trained with a motion penalty reduced fast-edge disagreement from 21.536 with Search to 18.225. It also more than doubled the stable-edge error relative to full XL.

The Scale, Search and Motion combination approached XL in whole-frame disagreement at 2.324 against 2.293. Its fast-edge score was 20.351 against 18.358, and flicker was 1.088 against 0.515. This is an important qualification to the promising result on the 22 labeled clips.

## Shrinking the GPU work

The [WebGPU graph study](buffers17.md) covers packing, tiling, fusion and projection order. The strongest repeatable graph improvement came from combining interpolation with the next operation. The number of compute dispatches fell from 59 to 55, keeping 37 integer stages. The graph now shares 18 × 18 patches within thread groups, stores the two useful half-precision features instead of four and avoids writing four intermediate tensors. The model download stays the same.

The fused graph saves 2.19 MiB of working storage at 448 × 256 and 4.69 MiB at 640 × 384. They reduced median segmentation time by 12–21% in the three matched graph tests. All raw output values read back for the 72 test frames agreed with the previous graph on this driver. The initial 1080p worker study was more variable, so we repeated the worker measurements and also tested the actual receiver.

The [scalar alpha trial](alpha17.mjs) replaces the final four-channel opacity buffer with one channel and adapts both ends of the buffer. At 448 × 256 this can save another 672 KiB in FP16 or 448 KiB with FP32 storage. The latter tests the cost of storing a wider value with the same arithmetic. The [texture study](history17.md) describes reducing WebGL intermediate channels, keeping history in normalized bytes, using ten bits for camera color and compressing both blur targets. These are logical sizes. We did not measure traffic on the physical memory bus.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, beta 16 | 12.027 | 24.965 | 2.732 | 2.807 | 1.179 | 5.268 |
| HD, beta 16 | 9.797 | 20.082 | 2.422 | 3.012 | 1.904 | 4.734 |
| Small, fused | 12.027 | 24.965 | 2.732 | 2.807 | 1.179 | 5.268 |
| HD, fused | 9.797 | 20.082 | 2.422 | 3.012 | 1.904 | 4.734 |
| Small, fused build | 12.027 | 24.965 | 2.732 | 2.807 | 1.179 | 5.268 |
| HD, fused build | 9.797 | 20.082 | 2.422 | 3.012 | 1.904 | 4.734 |
| Small, fused build, scalar FP16 | 12.027 | 24.965 | 2.732 | 2.807 | 1.179 | 5.268 |
| HD, fused build, scalar FP16 | 9.797 | 20.082 | 2.422 | 3.012 | 1.904 | 4.734 |
| Small, fused, byte history | 12.024 | 24.965 | 2.732 | 2.806 | 1.180 | 5.267 |
| HD, fused, byte history | 9.794 | 20.086 | 2.422 | 3.012 | 1.904 | 4.733 |
| HD, narrow head | 9.754 | 20.078 | 2.411 | 3.152 | 2.232 | 4.320 |
| HD, byte history | 9.752 | 20.083 | 2.411 | 3.152 | 2.233 | 4.319 |
| HD, 10-bit input | 9.743 | 20.071 | 2.410 | 3.153 | 2.234 | 4.292 |

The table above scores labeled 720p motion after temporal filtering. The rows below measure disagreement on the webcam clips. The two versions of the fused graph use the experimental shader generator and the cleaned build. HD on WebGPU remains a benchmark configuration. In the app, the optimized path applies to supported Small models.

| Model | Edge | Fast | Stable | Whole | Excess | Missing | Spots |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, beta 16 | 12.331 | 20.622 | 0.964 | 2.688 | 0.941 | 0.708 | 1.105 |
| HD, beta 16 | 10.919 | 18.910 | 0.750 | 2.907 | 1.322 | 0.737 | 4.224 |
| Small, fused | 12.331 | 20.622 | 0.964 | 2.688 | 0.941 | 0.708 | 1.105 |
| HD, fused | 10.919 | 18.910 | 0.750 | 2.907 | 1.322 | 0.737 | 4.224 |
| Small, fused build | 12.331 | 20.622 | 0.964 | 2.688 | 0.941 | 0.708 | 1.105 |
| HD, fused build | 10.919 | 18.910 | 0.750 | 2.907 | 1.322 | 0.737 | 4.224 |
| Small, fused build, scalar FP16 | 12.331 | 20.622 | 0.964 | 2.688 | 0.941 | 0.708 | 1.105 |
| HD, fused build, scalar FP16 | 10.919 | 18.910 | 0.750 | 2.907 | 1.322 | 0.737 | 4.224 |

On all 22 labeled clips and all four webcam recordings the fused build, generated fusion and scalar FP16 output matched the earlier graph at the recorded precision for both tested mask sizes. The scalar design uses the same half-precision opacity with different storage. Normalized byte history gave small changes to the averages. These short sequences do not exclude a larger effect after prolonged reuse.

Compressing the blur targets can alter the picture even if the mask is unchanged. The [synthetic color check](history17-light.mjs) found a maximum 39-level shift out of 255 for an adverse low-coverage pattern after compensation. We kept floating-point blur targets.

## How fast is the complete worker?

We used [synchronized worker batches](burst15.js) with the first frame of webcam recording 6 cloned at 1920 × 1080. Each timing includes transfers between frames, inference, previous-frame history, background separation, blur and composition. The worker waits for GPU completion at the end of each batch of eight. Each trial has two warmup batches, then at least five measured batches and one second per blur strength. A and B show the median batch time per frame in milliseconds in forward and reverse order within each series. The [complete data](measurements/worker17.csv) also report the number of batches and 90th percentiles.

The batches measure throughput on a repeated image. They smooth out the single-frame delay of an XL refresh. A moving person can change the amount of refinement work, and the frame still has to reach a receiver.

### WebGPU

| Model | Low A | Low B | Very high A | Very high B |
| --- | ---: | ---: | ---: | ---: |
| Small, beta 16 | 8.06 | 7.82 | 9.02 | 7.92 |
| Small, tiled | 7.74 | 7.60 | 8.03 | 7.89 |
| Small, direct | 8.43 | 7.74 | 9.59 | 7.84 |
| Small, fused build | 7.62 | 7.17 | 7.76 | 7.39 |
| Small, fused build, scalar FP16 | 7.47 | 7.03 | 7.91 | 7.26 |
| Small, fused build, scalar FP32 | 7.05 | 7.22 | 7.62 | 7.60 |
| Small, fused build, byte history | 6.97 | 7.55 | 7.38 | 7.28 |
| Small, fused build, 8-bit blur | 6.93 | 7.05 | 7.08 | 7.08 |
| Small 512, beta 16 | 9.04 | 9.24 | 9.33 | 9.44 |
| Small 512, fused build | 8.15 | 8.13 | 8.31 | 8.36 |
| Small 512, fused build, scalar FP16 | 8.03 | 8.04 | 8.25 | 8.64 |
| HD, beta 16 | 12.76 | 12.84 | 12.87 | 13.12 |
| HD, fused build | 10.94 | 11.15 | 11.61 | 11.89 |
| HD, fused build, scalar FP16 | 11.49 | 13.37 | 11.51 | 12.84 |
| HD, fused build, byte history | 11.85 | 11.10 | 12.54 | 11.34 |

The fused build was faster in all 12 matched comparisons in this repeat. It reduced 448 Low worker time from 8.063 to 7.619 ms and from 7.819 to 7.175 ms. The 512 Very high comparisons improved from 9.33 and 9.44 ms to 8.31 and 8.36 ms, reversing the regression in the first screen. The original screen remains in the linked study. Absolute times vary with load and run order.

The extra scalar FP16 output helped slightly at Low blur on Small, with mixed results at Very high and worse Low timings for HD. The synchronized benchmark provided little reason to take on a second change to the interface between the final convolution and the history shader. Byte history and the ten-bit input can shift individual masks. The production changes retain the existing formats at both interfaces.

### WebGL storage

| Model | Low A | Low B | Very high A | Very high B |
| --- | ---: | ---: | ---: | ---: |
| HD | 12.52 | 12.70 | 12.69 | 12.71 |
| HD, narrow head | 14.70 | 12.54 | 14.35 | 13.09 |
| HD, byte history | 13.81 | 12.16 | 12.74 | 12.56 |
| HD, 10-bit input | 12.28 | 12.29 | 12.30 | 12.46 |
| HD, 8-bit blur | 11.89 | 12.08 | 12.44 | 12.28 |
| XL | 26.54 | 26.66 | 26.93 | 26.70 |
| XL, narrow head | 26.40 | 28.29 | 26.13 | 29.19 |
| XL, 10-bit input | 25.64 | 25.31 | 25.32 | 25.23 |

Compressed WebGL input, opacity, and history together saved 4.45 MiB at 640 × 384. That combination was slightly faster in both orders on this laptop. Narrowing the last feature and opacity textures alone was inconsistent. The improvement from a different camera color format was small relative to the variation seen elsewhere. We retained the existing WebGL layout.

### Spatial refinement

| Model | Low A | Low B | Very high A | Very high B |
| --- | ---: | ---: | ---: | ---: |
| HD | 13.00 | 12.59 | 12.76 | 12.66 |
| Scale HD + pyramid | 13.18 | 13.00 | 14.75 | 12.93 |
| HD, Tiny | 13.73 | 15.19 | 14.36 | 14.07 |
| HD, Motion | 15.57 | 15.45 | 15.76 | 16.49 |
| HD, Detail | 18.77 | 21.09 | 19.34 | 22.02 |
| HD, Careful | 14.39 | 14.43 | 14.15 | 14.26 |
| HD, Rapid | 15.01 | 17.38 | 15.34 | 16.20 |
| HD, Balanced | 17.14 | 16.88 | 17.48 | 16.40 |
| HD, Sparse | 13.56 | 13.56 | 15.46 | 13.65 |
| HD, Motion, Dense | 18.73 | 17.38 | 18.20 | 17.89 |
| HD, Motion, raised threshold | 16.19 | 15.94 | 16.16 | 16.36 |
| HD, Motion, 1.5× | 13.60 | 14.34 | 13.31 | 14.55 |
| HD, Motion, half strength | 15.44 | 18.15 | 15.55 | 17.29 |
| HD, Detail, 1.5× | 14.19 | 14.75 | 14.16 | 16.43 |
| HD, Careful, 1.5× | 12.68 | 13.45 | 13.01 | 12.86 |
| HD, Crisp | 14.44 | 14.82 | 14.49 | 14.53 |
| HD, Guard | 15.86 | 15.92 | 16.06 | 16.05 |
| Scale HD, Balanced | 16.32 | 15.47 | 15.18 | 15.05 |
| Scale HD, Rapid | 15.22 | 16.35 | 16.34 | 16.39 |
| Scale HD, Tiny | 15.81 | 13.70 | 15.81 | 14.05 |
| HD, Balanced, 1.5× | 13.64 | 12.76 | 13.39 | 13.43 |

### Two-network processing

| Model | Low A | Low B | Very high A | Very high B |
| --- | ---: | ---: | ---: | ---: |
| HD, XL every 4, strict | 15.80 | 16.03 | 17.00 | 16.11 |
| HD, XL every 4, Tiny gate | 17.93 | 16.19 | 16.24 | 15.85 |
| HD, XL every 4, Motion gate | 16.46 | 19.35 | 16.29 | 18.39 |
| HD, XL every 4, Wide gate | 16.41 | 16.46 | 16.34 | 16.64 |
| HD, XL every 4, Motion gate, Motion | 18.74 | 20.26 | 19.71 | 18.68 |
| Scale HD, XL every 4, strict, Rapid | 17.36 | 17.99 | 18.04 | 17.74 |
| Scale HD, XL every 4, search, Motion | 17.96 | 21.34 | 18.66 | 18.73 |
| Scale HD, XL every 4, strict, Tiny | 17.07 | 16.84 | 17.18 | 16.93 |
| Small, XL every 4, Motion gate, Motion | 14.82 | 14.93 | 15.40 | 14.94 |

With Low blur, Motion at camera resolution took 15.57 and 15.45 ms per frame. Running the same fit on every pixel cost 18.73 and 17.38 ms. The learned risk map saved 17% and 11% of worker time against dense refinement with little change in fast-edge error. Raising the threshold further did not make it faster in these two trials.

A separate 960 × 576 correction followed by guided reconstruction took 13.60 and 14.34 ms with Low blur. It gave up 0.017 points on the 720p fast-edge score and reduced the stable-edge error from 2.672 to 2.629. It was particularly useful for Detail. That model dropped from 18.77–21.09 ms to 14.19–14.75 ms. The extra pass can save time when it replaces expensive per-pixel work at 1080p.

The periodic XL variants fit inside 33.3 ms on **average** in the batch tests. The Motion gate plus Motion correction took 18.74–20.26 ms at Low, and reducing HD to Small cut that to 14.82–14.93 ms. That change also raised fast-edge error on the 720p set from 18.912 to 21.641 and flicker from 3.180 to 4.133. We kept HD for the end-to-end gate test.

## End-to-end playback

The [WebRTC runner](play.js) used two isolated Edge contexts on the same laptop. A ten-second 1080p recording of a person moving their hands around a headset looped through the fake camera source at 30 fps. Calls used Low blur and VP8 with a 3.5 Mbps ceiling. Timing began after two seconds of warmup. Both the minimum sampled receiver height and the final decoded size must confirm 1080p for every test. The benchmark pins resolution. The app can reduce it under pressure.

**Worker**, **Preview**, **Encoded**, **Decoded** and **Displayed** are frames per second. The first counts processed images returned to the page. Preview counts video callbacks. The RTP report provides encoded and decoded counts. Displayed uses the change in total video frames less dropped video frames at the receiver. **Gaps** counts intervals of at least 100 ms between expected display times in receiver callbacks. A busy page may miss a callback. **Show p95** is the 95th percentile in milliseconds from receive time to expected display time. It excludes capture, processing at the sender and transit.

| Model | Worker | Preview | Encoded | Decoded | Displayed | Gaps | Show p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, beta 16 | 30.00 | 29.76 | 29.41 | 29.49 | 28.21 | 1 | 94.60 |
| Small, fused build | 29.98 | 29.98 | 29.71 | 29.72 | 27.48 | 1 | 103.10 |
| HD | 29.66 | 29.18 | 28.19 | 28.19 | 27.79 | 6 | 118.50 |
| XL | 20.16 | 18.00 | 14.86 | 14.71 | 12.31 | 58 | 428.20 |
| HD, Tiny | 28.24 | 27.04 | 25.09 | 24.85 | 22.53 | 21 | 198.80 |
| HD, Motion | 28.24 | 27.36 | 26.06 | 25.74 | 24.30 | 16 | 189.50 |
| HD, Rapid | 27.28 | 25.68 | 23.73 | 23.97 | 21.41 | 23 | 201.60 |
| Scale HD, Tiny | 28.08 | 26.24 | 24.21 | 24.05 | 22.69 | 18 | 170.00 |
| Scale HD, Rapid | 24.96 | 23.12 | 21.42 | 21.50 | 19.10 | 37 | 241.20 |
| HD, XL every 4, Motion gate, Motion | 29.84 | 29.28 | 28.76 | 28.84 | 28.44 | 1 | 154.60 |
| Scale HD, XL every 4, strict, Rapid | 29.68 | 29.60 | 29.33 | 29.49 | 27.41 | 5 | 151.40 |
| Scale HD, XL every 4, search, Motion | 25.44 | 22.72 | 20.14 | 19.74 | 17.82 | 39 | 295.30 |
| Scale HD, XL every 4, strict, Tiny | 29.60 | 29.12 | 28.29 | 28.37 | 26.45 | 7 | 174.50 |
| HD, Balanced | 29.27 | 28.32 | 27.72 | 27.72 | 26.68 | 4 | 179.10 |
| Scale HD, Balanced | 30.00 | 29.92 | 29.88 | 29.80 | 29.08 | 1 | 76.40 |
| Scale HD + pyramid | 30.00 | 30.00 | 29.57 | 29.57 | 29.25 | 0 | 74.80 |
| HD, Motion, 1.5× | 30.00 | 30.00 | 29.80 | 29.89 | 29.65 | 0 | 73.70 |
| Small, fused build | 29.91 | 29.66 | 29.37 | 29.71 | 29.38 | 0 | 68.90 |
| Small, beta 16 | 30.00 | 29.83 | 29.30 | 29.30 | 29.13 | 0 | 68.70 |
| Small 512, beta 16 | 30.00 | 29.92 | 29.64 | 29.55 | 29.39 | 1 | 70.70 |
| Small 512, fused build | 30.00 | 29.83 | 29.47 | 29.64 | 29.39 | 0 | 61.90 |
| Small 512, fused build | 30.08 | 29.83 | 29.22 | 29.14 | 28.81 | 0 | 73.90 |
| Small 512, beta 16 | 30.00 | 29.91 | 29.71 | 29.80 | 29.47 | 1 | 69.20 |
| Small, beta 16 | 29.92 | 29.75 | 29.89 | 29.80 | 29.22 | 0 | 68.40 |
| Small, fused build | 29.98 | 29.90 | 29.78 | 29.69 | 29.03 | 0 | 75.60 |

The WebGPU follow-up trials ran in both orders for 12 seconds each. The initial calls lasted 12.5 seconds. The following motion trials repeated seven of those cases with a longer measuring period of 18 seconds. They ran in a different order.

| Model | Worker | Preview | Encoded | Decoded | Displayed | Gaps | Show p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD, Motion, 1.5× | 30.05 | 30.00 | 30.03 | 30.09 | 29.76 | 1 | 70.30 |
| Scale HD, Balanced | 29.89 | 29.83 | 29.48 | 29.42 | 28.25 | 3 | 87.90 |
| Scale HD, XL every 4, search, Motion | 26.55 | 24.44 | 22.04 | 21.87 | 20.31 | 54 | 223.90 |
| Scale HD, XL every 4, strict, Rapid | 28.72 | 25.89 | 25.03 | 25.03 | 22.37 | 31 | 149.20 |
| HD, XL every 4, Motion gate, Motion | 29.32 | 28.65 | 27.18 | 27.13 | 25.79 | 16 | 151.30 |
| HD, Motion | 29.72 | 29.50 | 29.26 | 29.31 | 25.64 | 8 | 133.00 |
| HD, Rapid | 30.00 | 29.61 | 28.75 | 28.86 | 26.97 | 4 | 110.40 | The [call log](measurements/call17.csv) includes encoder implementation, timing variation, post-receive delay, drops, jitter buffering and XL frame fraction. Every row in this series used VP8. The quality replays use every input frame in order. They do not drop inputs to simulate the separate call results. Missed processing deadlines can leave the rendered mask further behind in a real call.

The 960 × 576 Motion pass was the closest to 30 displayed fps in both the 12.5 and 18 second trials, at 29.65 and 29.76. Full-size Motion displayed 24.30 and 25.64. Scale with Balanced reached 29.08 and 28.25. Small differences above 30 on individual counters come from sampling near a frame boundary. A 30 fps source limits sustained throughput.

The initial periodic XL trials used the larger model on 24.93–25.16% of completed frames. The learned gate with Motion reached 28.44 displayed fps and Strict with Rapid reached 27.41. Search with Motion, the closest to XL on the labeled 720p set, reached 17.82. Its 95th percentile interval between processed images was 123.3 ms against 61.2 for Strict with Rapid. The corresponding receiver callbacks had 39 and 5 gaps over 100 ms. All three used the same resolution and bitrate ceiling.

In the isolated Small model repeats, the earlier 448 build displayed 29.13 and 29.22 fps. The fused build reached 29.38 and 29.03. At 512, the older build reached 29.39 and 29.47 against 29.39 and 28.81. The new build recorded no 100 ms gaps in those four calls. The earlier 12.5-second 448 test did have one gap. We chose the four fusions for the reproducible graph speedup and storage savings. The call results do not show a consistent improvement in displayed fps.

The longer trials confirmed the cost of model switching. Strict with Rapid fell to 22.37 displayed fps and the learned gate with Motion to 25.79. Search with Motion rose to 20.31 but still recorded 54 receiver gaps. Rapid on its own improved from 21.41 to 26.97, illustrating the size of the variation. No configuration here establishes sustained 30 fps.

These tests share one CPU and one GPU between sender and receiver. Neither a fast worker nor a fast local preview establishes 30 displayed fps. The trials cannot establish sustained performance on other laptops, phones or real networks. There was no comparison to Google Meet.

## Recommendations

1. Keep the fused Small WebGPU graph. Leave the history and blur targets at their current precision. The remaining memory savings did not justify the changes in timing or color fidelity.
2. Train the next correction directly at 960 × 576. The current staged model reuses the camera-resolution weights. Combine Rapid's response to motion with the stability penalty from Balanced. Add a separate loss for residual opacity where a person has just left a pixel.
3. Add training examples with small off-center people and large high-contrast background objects. Keep these evaluation clips out of training. Validate with longer, independently labeled webcam recordings and data cleared for redistribution before replacing a public model.
4. Defer periodic XL in the default path. If revisiting it, train on the actual merged and filtered output for a full sequence. Measure the flicker on and around every XL update, including when the browser skips an input frame.

## Reproduction

Start with the [beta 16 setup](STUDY16.md#reproduction), a checkout containing beta 16 history, and the same browser environment. Keep the data root `HD` outside the served project. The [camera-resolution training instructions](local17.md#reproduction) include input preparation and model verification. Run the commands below from the meet folder with the Python environments from those instructions. Prepare the [joint training split](joint.md) and [beta 16 hybrid map](uncertainty16.md) first. The `encoder` folder and `protect.json` provide the previous comparisons. The setup here uses PowerShell.

~~~powershell
$env:LAB = "$env:HD/round17"
$env:BURST16 = "$env:HD/round15"
$env:DEEP = "$env:HD/deep"
$env:TEST_CAMERA = "$env:LAB/meeting.y4m"
New-Item -ItemType Directory -Force "$env:LAB/uncertain"
Copy-Item "$env:HD/round16/uncertain/hybrid.json" "$env:LAB/uncertain/"
Copy-Item "$env:HD/round16/encoder" "$env:LAB/" -Recurse
Copy-Item "$env:HD/round16/protect.json" "$env:LAB/"
$env:ANCHORS17 = '1'
node benchmarks/hd/cache-sequence.mjs
Remove-Item Env:ANCHORS17
python -B benchmarks/hd/gate17.py
ffmpeg -nostdin -v error -threads 2 -i "$env:BURST16/data/6.mp4" -an -pix_fmt yuv420p -f yuv4mpegpipe "$env:TEST_CAMERA"
~~~

To reproduce the separate HD holdout, place `train-00001-of-00165.parquet` from the pinned dataset revision above at `$env:LAB/train.parquet`. It is 995,078,819 bytes. Use PyArrow 20 and Pillow 12 with FFmpeg on the path. The [selector](native17.py) also needs the two original training and evaluation manifests under `HD/round14/real`. This run used video IDs 51, 52, 53, 57, 59, 64, 66 and 69. These clips did not contribute to model fitting or checkpoint selection.

~~~powershell
python -B benchmarks/hd/native17.py
python -B benchmarks/hd/native17.py --preview
python -B benchmarks/hd/native17.py --direction
$env:OUTPUT = 'bitmap'
$env:HD_OUTPUT = '1'
$env:PIN_OUTPUT15 = '1'
$env:SUITE = 'video'
$env:RUNS = '1'
$env:DIRECT_FIXTURES = '1'
$env:BATCH_VIDEO = '1'
$env:FIXTURES_ROOT = "$env:LAB/native"
$env:CASES = 'v640_deep_streamHold~stock~single~~control,v1280_xl_streamHold~stock~single~~control,v640_deep_streamHold~stock~single~~motion,v640_deep_streamHold~stock~single~~rapid'
npm run --silent bench:hd | Tee-Object "$env:LAB/nativeA.log"

$env:SUITE = 'burst'
$env:RUNS = '2'
$env:DURATION_MS = '1000'
$env:CASES = 'v448_small_streamHold~stock~single~~int17,v448_small_streamHold~stock~single~~shipped'
npm run --silent bench:hd | Tee-Object "$env:LAB/timeExample.log"

$env:SUITE = 'call'
$env:RUNS = '1'
$env:DURATION_MS = '12500'
npm run --silent bench:hd | Tee-Object "$env:LAB/callExample.log"
python -B benchmarks/hd/round16.py --beta17
~~~

Use the case identifiers in the measurement files for other runs. The [trial setup](trial17.mjs) applies changes to local in-memory modules. `int17` loads the beta 16 baseline from Git. `fuse17` reconstructs the four fusions and `shipped` loads the current integer module. `narrow` is the Sparse model. `sparse` raises the threshold of an existing fit. For mask replays keep a single combination of storage layout, integer shader and final alpha format in each command. Use the earlier fixture variables for the labeled 720p set and the four webcam clips. For the 12-frame clips use the `native` prefix. For the supplementary motion sample set `FIXTURES_ROOT` to `$env:LAB/direction` and name logs starting with `direction`. Use `real` for webcam logs. Keep only trial logs at the top level of `LAB`. The [collector](round16.py) validates frame counts, per-scene means, direction counts and receiver resolutions. It also compares the experimental and production shader results when both logs are available.
