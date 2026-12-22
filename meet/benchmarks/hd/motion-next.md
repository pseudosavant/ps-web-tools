# Longer motion histories for camera backgrounds

The [earlier study](temporal.md) found that learning when to trust an old mask helped with flicker. During quick gestures the four extra memory channels in Action helped more. They also cost 3.75 MiB at 640 × 384. Here we tested whether richer local evidence and longer training sequences could improve that tradeoff with the original two textures.

## Design

Each [cell](motion-next.js) reads the current RGB and raw opacity plus one prior pixel containing corrected opacity and previous RGB. History is discarded on the first frame, a large scene change, a non-increasing timestamp or a gap of at least 125 ms. Only RGB from the current frame contributes to the picture. The previous color is used to estimate motion.

A 16-input fit samples the current color and opacity two pixels away along each axis. A 24-input fit adds four samples at a radius of six. For each ring the model measures the opacity range, an average weighted by similarity to the center color, color variation and the opacity change suggested by a local linear color model. The outer ring is useful when blur or a low-contrast boundary makes a closer gradient ambiguous. The second ring costs eight extra texture reads per active pixel. Both versions skip the neighborhood and neural network when opacity is within 0.005 of either endpoint.

The network has one hidden layer with a rectified linear activation. It predicts retention, fresh opacity correction and a motion adjustment. When a pixel transitions from likely foreground toward background, a smooth gate reduces retention. The blended correction can lower opacity by at most 0.40 or increase it by at most 0.36. A smooth taper suppresses the correction near confident predictions. These limits allow larger changes than beta 12, which capped both directions at 0.24. Labeled background error and loss of foreground both matter when evaluating this tradeoff.

The **hold** variants add a second check for quiet edges. When the largest color change is below 0.018 and the new estimate differs from the last by less than 0.12, they move 68% of the way back toward the old opacity before the final taper and clamp. This weight fades to zero as the color difference approaches 0.085 or opacity disagreement approaches 0.42. This costs arithmetic but needs no extra texture reads, learned weights or hidden-state buffers.

## Training

We used the same 160 training portraits and 20 separate validation portraits as [beta 12](temporal.md#training), with eight cached predictions per source. For each portrait, the [trajectory generator](motion-next-features.py) samples 896 trajectories with replacement. A quarter favor uncertain moving pixels, a quarter favor moving pixels, three eighths favor uncertain regions and the rest cover the available interior. The result is 143,360 training trajectories and 17,920 validation trajectories.

A trajectory has 16 observations. Random phase, reversals and steps of one to three frames vary the path through the original eight observations. Half the paths also move the sampling point with an independent oscillation of up to four pixels per axis. A quarter include a displacement of up to 13 pixels per axis for five steps. These are local approximations of bending motion and occlusion. They do not produce independent new video frames, realistic motion blur or actual articulated movement. The model differentiates through all 15 recurrent updates. The first prediction is the raw mask.

[Training](motion-next.py) uses Adam on CPU, 12 epochs of 35 batches of 4,096 trajectories, gradient clipping at 1 and a cosine learning rate schedule from 0.012 to 0.001. Validation chooses the checkpoint. No VRM motion scenes are used by the trainer. Weights in the table multiply absolute opacity error on fast pixels, frame-to-frame error and excess background opacity. Fast includes the unit base weight. For Anchor, Glide and Stream the change weight gains 1.1 on stable pixels.

| Fit | With hold | Inputs | Hidden | Parameters | Fast | Change | Excess |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stride | hold | 24 | 12 | 339 | 5 | 0.45 | 1.4 |
| surge | quiet | 24 | 16 | 451 | 9 | 0.32 | 2.8 |
| sprint | still | 16 | 8 | 163 | 6 | 0.40 | 1.9 |
| shield | shieldHold | 24 | 12 | 339 | 4 | 0.82 | 2.6 |
| rush | rushHold | 24 | 12 | 339 | 11 | 0.70 | 3.6 |
| skim | skimHold | 24 | 8 | 227 | 6 | 0.64 | 2.1 |
| anchor | anchorHold | 24 | 12 | 339 | 6 | 0.85 | 2.4 |
| glide | glideHold | 16 | 8 | 163 | 6 | 0.85 | 2.4 |
| stream | streamHold | 24 | 16 | 451 | 9 | 0.96 | 2.8 |

## Validation

Scores are percentage points of opacity on the 15 predicted steps. Overall is mean absolute error. Change is the mean absolute error of successive opacity differences. Fast is opacity error when the label changes by more than 0.25. Stable is change error below 0.008 label movement. Excess counts extra opacity where the label is below 0.02. Missing counts lost opacity where it is above 0.98. The sampling emphasizes difficult regions, so these values are not directly comparable with full-image or outline scores. This control evaluates the recurrent cell before full-resolution edge refinement. There are no scene cuts or frame gaps in these trajectories.

| 640 model | Overall | Change | Fast | Stable | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw 640 | 10.782 | 7.950 | 14.204 | 2.708 | 1.132 | 11.004 |
| steady | 10.628 | 7.436 | 14.354 | 2.303 | 1.515 | 10.204 |
| action | 10.355 | 7.299 | 13.363 | 2.402 | 1.259 | 10.513 |
| stride | 10.163 | 7.258 | 12.604 | 2.512 | 1.228 | 10.603 |
| hold | 10.176 | 7.107 | 12.659 | 2.322 | 1.160 | 10.625 |
| surge | 10.234 | 7.477 | 12.308 | 2.634 | 1.064 | 10.839 |
| quiet | 10.209 | 7.241 | 12.354 | 2.414 | 1.050 | 10.816 |
| sprint | 10.291 | 7.386 | 12.693 | 2.539 | 1.250 | 10.611 |
| still | 10.302 | 7.228 | 12.747 | 2.342 | 1.172 | 10.657 |
| shield | 10.192 | 7.017 | 12.701 | 2.312 | 1.028 | 10.810 |
| shieldHold | 10.228 | 6.945 | 12.750 | 2.170 | 1.014 | 10.821 |
| rush | 10.247 | 7.477 | 12.439 | 2.666 | 1.123 | 10.872 |
| rushHold | 10.227 | 7.256 | 12.488 | 2.442 | 1.092 | 10.838 |
| skim | 10.197 | 7.293 | 12.690 | 2.533 | 1.141 | 10.718 |
| skimHold | 10.207 | 7.121 | 12.743 | 2.323 | 1.093 | 10.711 |
| anchor | 10.184 | 7.011 | 12.653 | 2.272 | 1.081 | 10.733 |
| anchorHold | 10.229 | 6.966 | 12.701 | 2.156 | 1.061 | 10.753 |
| glide | 10.301 | 7.071 | 12.872 | 2.253 | 1.173 | 10.704 |
| glideHold | 10.347 | 7.020 | 12.928 | 2.121 | 1.120 | 10.734 |
| stream | 10.209 | 7.093 | 12.507 | 2.339 | 1.063 | 10.765 |
| streamHold | 10.231 | 7.006 | 12.557 | 2.196 | 1.050 | 10.768 |

On this validation set Surge was the strongest for fast motion and Glide with hold had the lowest residual change at stable pixels. Stream with hold improved fast error, stable error and background excess relative to both earlier learned models. It missed more foreground. These tradeoffs are one reason to compare actual moving subjects before choosing a model.

## Native 448 control

We also moved crops of the 20 cached validation portraits with native Small predictions at 448 × 256 or 256 × 448. Each of eight offsets shifts an existing texture by a constant number of pixels, followed by the same trajectory sampler. RGB, the mask and the label move together. This tests how the same 640-trained cells react to different mask shapes and edge statistics. It omits prediction jitter, changing illumination and independent motion between foreground and background. Full video tests take precedence.

| 448 model | Overall | Change | Fast | Stable | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw 448 | 5.704 | 7.454 | 13.400 | 1.112 | 2.919 | 1.051 |
| steady | 6.089 | 7.715 | 14.738 | 1.078 | 3.211 | 0.892 |
| action | 5.659 | 7.169 | 13.332 | 1.066 | 2.966 | 0.968 |
| stride | 5.521 | 6.977 | 12.592 | 1.086 | 2.999 | 0.969 |
| hold | 5.500 | 6.931 | 12.620 | 1.040 | 2.956 | 0.968 |
| surge | 5.466 | 6.976 | 12.310 | 1.104 | 2.878 | 1.007 |
| quiet | 5.450 | 6.923 | 12.335 | 1.055 | 2.857 | 1.000 |
| sprint | 5.526 | 7.028 | 12.533 | 1.094 | 2.950 | 0.991 |
| still | 5.502 | 6.976 | 12.557 | 1.045 | 2.908 | 0.990 |
| shield | 5.441 | 6.869 | 12.643 | 1.029 | 2.864 | 0.988 |
| shieldHold | 5.439 | 6.850 | 12.667 | 1.000 | 2.850 | 0.986 |
| rush | 5.500 | 7.024 | 12.449 | 1.120 | 2.930 | 1.011 |
| rushHold | 5.486 | 6.973 | 12.475 | 1.069 | 2.904 | 1.002 |
| skim | 5.509 | 6.999 | 12.670 | 1.079 | 2.946 | 0.981 |
| skimHold | 5.495 | 6.957 | 12.699 | 1.032 | 2.912 | 0.976 |
| anchor | 5.475 | 6.898 | 12.673 | 1.024 | 2.894 | 0.975 |
| anchorHold | 5.473 | 6.883 | 12.696 | 0.999 | 2.881 | 0.975 |
| glide | 5.511 | 6.962 | 12.739 | 1.033 | 2.921 | 0.975 |
| glideHold | 5.501 | 6.938 | 12.761 | 1.001 | 2.893 | 0.976 |
| stream | 5.471 | 6.907 | 12.550 | 1.035 | 2.893 | 0.976 |
| streamHold | 5.466 | 6.884 | 12.575 | 1.005 | 2.879 | 0.973 |

## Reproduction

From the meet folder, set `SEQUENCE_ROOT` as in [the earlier study](temporal.md#reproduction), pointing to the private directory containing the 1,440 frames and masks. Set `DEEP_NATIVE` and `DISTILL_ROOT` as in [the decoder experiments](NEXT.md#reproduction). Only the optional 448 control needs those final two directories. Use CPU PyTorch, Pillow and NumPy. Keep camera data, videos and training inputs outside the repository.

```powershell
$root = Split-Path $env:SEQUENCE_ROOT -Parent
python benchmarks/hd/motion-next-features.py $root
python benchmarks/hd/motion-next.py $root --destination "$root/motion-next-weights.js"
python benchmarks/hd/motion-next-check.py $root --native $env:DEEP_NATIVE --distill $env:DISTILL_ROOT
node benchmarks/hd/motion-next-export.mjs streamHold "$root/stream.mjs" "$root/stream-wg.mjs"
```

The check script compares the first eight steps of both reference implementations with the original code. The browser lab uses [the fitted weights](motion-next-weights.js). After a refit, compare the generated file with this module before replacing it. The exporter builds standalone WebGL and WebGPU modules for the selected fit, with shader coefficients embedded in the same order as the lab.
