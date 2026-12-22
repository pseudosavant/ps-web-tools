# Movement, trailing edges and stable contours

December 22, 2026 · Edge 159.0.4402.55 · Ryzen 5 5500U with integrated Radeon graphics

**The laboratory correction recovered most of the earlier moving-edge gain while reducing trails on the two-person clip.** A separate, simpler shader uses only the two XL masks already in memory. The measurements below separate those two results.

## Test design

We reused the [beta 19 comparison](STUDY19.md#image-checks). It covers 11 labeled clips and a separate two-person stress scene. Each clip contributes 48 consecutive 1920 × 1080 frames at 30 fps. That is 576 frames and 19.2 seconds of material. The [VRM-10K sources and restrictions](real-motion.md#data-and-separation) apply. These are the same examples used to explore the alternatives, so this experiment cannot establish performance on new subjects. No new weights were trained or redistributed.

Scores are opacity error in points out of 100. Lower is better. [Video metrics](video.js) use the union of the current and previous 18-pixel edge bands. Motion pools absolute error where the label changed by at least 64 of 255. Entry counts missing opacity after a rise. Trail counts excess opacity after a fall. Flicker averages changes in residual error where labels changed by at most two. Full-image error and flicker give each clip equal weight. The remaining columns pool eligible pixels. Two separate columns give motion and trail on the stress scene. These scores measure masks. They cannot quantify visible noise in the camera colors or the final blurred background.

## Combining an existing correction with motion direction

[Clear19](temporal19.md) can add opacity at edges where a person has already moved away. An exit penalty alone did little to resolve this. We kept the existing network frozen and tested 28 alternatives to applying its output directly, including controls that require no learned correction.

[Capture](motion20-capture.mjs) renders both outputs in a single browser pass using the beta 19 packed 1280 × 768 network. The red channel carries XL opacity, green carries Clear19 opacity and blue carries the maximum absolute color change on the mask grid multiplied by 12 and clipped to one. The offline [sample builder](motion20-sample.py) retains every pixel where the candidate can change the result, plus those positions on the next frame. All other positions still count through their exact control sums. The [scorer](motion20.py) reproduces both published control rows within 0.00011 points.

The **latchQuiet** variant estimates movement from changes in the XL opacity at the current pixel and its four neighbors at radii of 3 and 10 output pixels. The three weights are 0.50, 0.35 and 0.15. Added opacity requires evidence of a rising mask and a changing color. Removed opacity requires a falling mask. The filter resists small opacity changes where the picture hardly moved. Every correction acts on the output only. Feeding a correction back as the next prior could cause repeated overshoot.

| Offline variant | Full image | Motion | Entry | Trail | Flicker | Two-person motion | Two-person trail |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Packed XL | 2.447 | 22.97 | 15.66 | 20.70 | 1.432 | 14.14 | 13.40 |
| Clear19 | 2.453 | 21.35 | 14.11 | 20.14 | 1.472 | 14.56 | 16.38 |
| consent | 2.447 | 21.22 | 13.36 | 18.76 | 1.621 | 12.66 | 12.13 |
| brake | 2.437 | 21.30 | 14.52 | 17.49 | 1.498 | 12.55 | 10.82 |
| latch | 2.443 | 21.38 | 13.58 | 18.89 | 1.488 | 12.71 | 12.20 |
| latchQuiet | 2.442 | 21.47 | 13.73 | 19.02 | 1.431 | 12.73 | 12.24 |
| latchWide | 2.441 | 21.51 | 13.78 | 19.07 | 1.420 | 12.74 | 12.25 |

**latchQuiet reduced pooled motion error by 6.5% and trailing opacity by 8.1% relative to XL.** The earlier Clear19 improvement on motion was 7.1%. On the stress scene latchQuiet cut trail error by 8.7% versus XL and 25.3% versus Clear19. Aggregate flicker stayed close to XL. In the [individual results](measurements/motion20-clips.csv), eight of the eleven clips improved on motion, two showed no measurable change and one worsened by 0.057 points. Small subjects in clips 137 and 141 were largely missing from the original mask. A local adjustment could not recover them. Three clips showed increased flicker.

The [complete sweep](measurements/motion20.csv) shows why the lowest individual motion and trail scores were insufficient. The consent variant raised average flicker by 13%. The brake variant cut trails further but raised flicker by about 5%. Later trials widened the quiet range after seeing the first comparisons. The Clear19 coefficients stay in research storage because the training data have noncommercial restrictions. The offline tests measure image quality only. The cost of this extra model and the full-resolution correction would need separate timing in a deployable implementation.

## Lightweight WebGPU variants

The [shader test](motion20-verify.mjs) uses the packed beta 19 graph directly. It takes two filtered samples at the same position, one in each of the current and previous mask textures. Both textures already contain opacity and the local camera colors. This avoids the separate trained correction and needs no new mask history. Fully transparent and fully opaque outputs stay unchanged. A reset frame receives no adjustment. A gate acts on the final guided opacity without changing what the next frame sees.

The offline gate approximates movement using 8-bit output masks. The shader instead takes opacity differences directly from the two filtered textures. The differences matter near edges. The table below uses measured shader output on the same frames. Each pass writes up to three alternatives in the RGB channels and scores each with the original browser code. Measurement replays include label loading, GPU readback and scoring, so their elapsed times do not predict live frame rates. The compact test temporarily permits 896 × 512 in the test renderer and uses the smaller XL graph's projection. It leaves the installed model and normal size check intact.

* **Lead30** adds 30% of the opacity change, clamped to half a unit before scaling. A smooth color gate starts at 0.0125 and saturates at 0.075 using the largest absolute channel difference on a zero to one scale.
* **Hold30** additionally resists small changes in quiet regions. **Wide30** increases the maximum resistance from 25% to 45% and broadens the range.
* **Edge30** requires an opacity change as well as the original color evidence. Its smooth opacity threshold runs from 0.05 to 0.20. **Color30** instead uses only a higher color threshold, 0.04 to 0.16.
* **Both35** combines the higher color threshold and the opacity threshold. It increases the maximum lead to 35% and resistance to 50%. In all three final variants, resistance fades out as confidence in movement rises or the absolute opacity change grows from 0.188 to 0.502. This lets the filter oppose small jumps even on a pixel whose color changed.

[All shader scores](measurements/motion20-gpu.csv) include a separate equal-weight clip average and additional controls with a higher lead.

[Per-clip sensitivity](measurements/motion20-sensitivity.csv) counts how often each candidate improved, worsened or tied. For each metric it repeats the comparison eleven times, dropping one clip each time, and reports the range of changes from the same grid's packed control. A negative delta means less error. This is a check for dependence on a single scene. It is not a confidence interval.

| XL mask width | Shader | Full image | Motion | Entry | Trail | Flicker | Two-person motion | Two-person trail |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1280 | Packed | 2.447 | 22.97 | 15.66 | 20.70 | 1.432 | 14.14 | 13.40 |
| 1280 | Hold30 | 2.448 | 22.35 | 13.68 | 19.09 | 1.471 | 13.33 | 11.66 |
| 1280 | Edge30 | 2.449 | 22.55 | 13.95 | 19.38 | 1.470 | 13.44 | 11.80 |
| 1280 | Color30 | 2.449 | 22.79 | 14.52 | 19.80 | 1.452 | 13.44 | 11.97 |
| 1280 | Both35 | 2.450 | 22.91 | 14.55 | 19.87 | 1.459 | 13.49 | 11.93 |
| 1024 | Packed | 2.429 | 24.01 | 19.13 | 19.10 | 1.613 | 15.86 | 16.46 |
| 1024 | Hold30 | 2.431 | 23.21 | 17.11 | 17.48 | 1.666 | 14.61 | 14.33 |
| 1024 | Edge30 | 2.432 | 23.42 | 17.41 | 17.78 | 1.663 | 14.76 | 14.52 |
| 1024 | Color30 | 2.432 | 23.63 | 17.93 | 18.13 | 1.640 | 14.76 | 14.67 |
| 1024 | Both35 | 2.432 | 23.73 | 17.97 | 18.21 | 1.648 | 14.79 | 14.63 |
| 896 | Packed | 2.524 | 25.25 | 21.88 | 18.90 | 1.960 | 19.66 | 20.98 |
| 896 | Color30 | 2.527 | 24.75 | 20.64 | 17.90 | 1.984 | 18.16 | 19.09 |
| 896 | Both35 | 2.528 | 24.86 | 20.70 | 18.00 | 1.992 | 18.17 | 19.06 |

**Hold30 improved motion and reduced trails on both packaged grids.** Relative to each grid's own packed control, pooled motion improved 2.7% on 1280 × 768 and 3.3% on 1024 × 640. Trail error improved 7.8% and 8.5%. In the two-person scene motion improved 5.7% and 7.9%, and trailing opacity improved about 13% on both grids. Small subjects that the original network missed are still missing.

There is a cost. Stable-edge error rose by 0.040 opacity points at 1280 and 0.053 at 1024, or 2.8% and 3.3%. At 1024, Hold30 reduced trail error in nine clips and tied the other two. It increased flicker in eight, reduced it in one and tied two. On either grid, dropping any one clip left the aggregate motion improvement, the reduction in trails and the increase in flicker intact. At 1024, Color30 roughly halved the added shimmer but also roughly halved the motion improvement. At 1280, its motion improvement reversed when one influential clip was omitted. None of the lightweight variants matched or beat the original holdout flicker on both grids. Hold30 is the more consistent choice when reducing trails takes priority. These differences are small in absolute opacity. No claim about perceptual significance follows from this test alone.

The 896 × 512 trial illustrates the quality cost of reducing the grid. Even Color30 at this size scored worse on motion and stable contours than the original 1024 × 640 mask. In particular, motion error in the stress scene increased from 15.86 to 18.16. The lower average trail on the 11 clips is only part of the picture. A mask that misses the subject can leave almost no trail.

The next step toward the stronger offline result is to use spatial agreement without evaluating the full correction network. The offline test compares each camera-guided opacity with the previous frame's camera-guided result. The shader has only the previous coarse opacity texture. A low-cost trial could retain a downsampled version of that opacity only near boundaries and test whether using the same representation in both frames stabilizes the correction. New footage with individual people labeled through occlusions would help distinguish clearing the background from losing an overlapping subject.

## Reproducing the comparison

Work from `meet` with [the original holdout fixtures](STUDY18.md#reproducing-the-results), Edge with packed WebGPU, Playwright and the beta 19 Git object. Set `HD`, `PLAYWRIGHT_PATH` and `CHROME_PATH` as in the earlier tests. The offline experiment also needs [the private Clear19 checkpoint](temporal19.md#reproduction) and the earlier hybrid uncertainty file. Keep all of those files and the resulting local caches outside the website. Python uses OpenCV 4.13 and NumPy 2.4 for the sample builder and offline sweep. The shader tests need no Python packages. The loopback fixture server uses a random path and serves only the image and label pairs in the local manifests.

~~~powershell
New-Item -ItemType Directory -Force "$env:HD/round20motion"
node benchmarks/hd/motion20-capture.mjs
python -B benchmarks/hd/motion20-sample.py
python -B benchmarks/hd/motion20.py
node benchmarks/hd/motion20-verify.mjs
node benchmarks/hd/motion20-verify.mjs --quiet --small
node benchmarks/hd/motion20-verify.mjs --quiet
node benchmarks/hd/motion20-verify.mjs --calm --compact
node benchmarks/hd/motion20-verify.mjs --calm --small
node benchmarks/hd/motion20-verify.mjs --calm
python -B benchmarks/hd/motion20-results.py
~~~

Use a fresh output directory. The [summary script](motion20-results.py) checks the scene order, frame counts, motion denominators and the original XL and Clear19 controls. The output directory contains `1280-overall.csv`, published as `motion20.csv`, plus `motion20-clips.csv`, `motion20-gpu.csv` and `motion20-sensitivity.csv`. Only these numerical summaries belong in the repository.
