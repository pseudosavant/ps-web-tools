# Can a laptop approach XL quality at 1080p30?

**Room to Meet beta 16** · December 21, 2026 · Ryzen 5 5500U · Integrated Radeon graphics · Edge 159

The 8-bit WebGPU changes are in the beta. The new encoders, uncertainty model, alternating XL renderer and delivery experiments stay in the benchmark suite. Camera defaults, fallback behavior and model downloads are unchanged.

**The closest practical experiment was Small with full XL every fourth frame.** It processed 29.92 fps and displayed 27.33 fps in a pinned 1080p VP8 call. Across 22 labeled 720p sequences its mean whole-frame error was 2.209 points, 3.3% above full XL at 2.138. On fast edges the gap grew to 13.3%. Full XL every frame displayed 14.46 fps in the same comparison. No mode established sustained XL quality at 30 displayed fps.

![Opacity error and displayed frame rate for nine experiments](measurements/quality16.svg)

**Four findings guide the next step.**

1. Training with smaller subjects improved the HD encoder without adding operations. Its biggest gain came from keeping a distant person in view. This needs more examples of people at different distances.
2. A learned uncertainty map helped identify confident mistakes. It added little to the quality of a reused mask. A fresh correction for moving regions is more promising.
3. Running one model per frame and alternating sizes made high-resolution details affordable on average. Old silhouettes caused errors during fast motion. Rejecting mismatched colors improved movement at the cost of more missing foreground.
4. Faster processing did not consistently translate into smoother playback. Frame arrival times, encoding and receiver scheduling all mattered. We kept the existing capture order and codec policy.

The most repeatable performance improvement came from replacing both arithmetic and intermediate storage. The new Small graph performs 37 convolution stages with packed integer products, up from 26. It skips two separate packing passes. Its output differs slightly from the previous graph. The comparisons below include both improvements and regressions.

## How the tests ran

Edge 159.0.4402.55 ran on a Ryzen 5 5500U with integrated AMD Radeon graphics, device 164C, driver 31.0.21923.11000. The browser used ANGLE Direct3D 11 for WebGL. The [runner](run.mjs) intercepts local requests and never captures a personal camera or contacts a meeting service. Timed browser tests ran serially. Training, synthetic checks and untimed accuracy comparisons can run in parallel. All model weights, training examples and recordings stay outside the website.

The [video replay](video.js) evaluates the same first eight frames of each of the [22 labeled 720p clips](MULTI.md) as the previous round. These are clips of moving people composited over other backgrounds. The [original motion data](real-motion.md) includes noncommercial research material. No derived training checkpoints are distributed. The 22 clips are held out from training but were examined during earlier tests. The comparisons are exploratory. The results can be sensitive to these particular clips.

All error columns are opacity percentage points. Smaller is better. **Edge** covers a band extending 12 pixels at 720p or 18 at 1080p. **Fast** scores edges changing by at least 64/255 between frames. **Stable** measures residual change at edges where the label changes by at most 2/255. **Excess** measures background incorrectly kept sharp. **Missing** measures lost foreground. These last two exclude the edge band. **Whole** averages absolute errors over the entire frame. We give each clip equal weight. History is reset between clips and advances at the recorded rate, independent of playback speed during scoring.

The [scores](measurements/video16.csv) also include overall temporal error, the change in the residual between consecutive frames. [Per-scene results](measurements/scenes16.csv) and [paired differences](measurements/pairs16.csv) include the win count and the minimum and maximum mean difference when leaving out each clip in turn. These ranges describe sensitivity to a single scene. They are not confidence intervals. These short sequences make it practical to compare many models but favor fresh reference frames over long-term tracking.

The [1080p webcam measurements](webcam.md) compare predictions on four independent Microsoft VCD recordings. They measure agreement with an imperfect offline reference from Robust Video Matting. The **Spots** column uses 288 previously chosen 4 × 4 patches of opaque foreground and background on 12 frames, including hands, headphones, glasses, clothing and gaps. The patches were visually classified by an AI assistant. They cover only a small part of each image. These tests do not provide dense 1080p ground truth. There is no head-to-head measurement of Google Meet.

## Five new encoder fits

The [encoder experiment](encoder16.md) replicated the first-stage network on the CPU, backpropagated through a frozen HD decoder and exported each fit in the original half-precision layout. The last four fits update all 693,144 trainable encoder and adapter parameters. They fit the same graph at inference. Context only updates the final six residual blocks. Distill uses human annotations and XL supervision. Scale adds examples where the person occupies less of the scene. HD denotes a 640 × 384 input with the HD decoder. Small uses 448 × 256. XL alone uses 1280 × 768. Pyramid adds the [learned spatial correction](MULTI.md) from beta 15.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 9.754 | 20.078 | 2.411 | 3.152 | 2.232 | 4.320 |
| Context HD | 10.193 | 20.459 | 2.409 | 3.240 | 2.182 | 5.364 |
| Motion HD | 9.933 | 20.198 | 2.430 | 3.180 | 2.198 | 4.752 |
| Retain HD | 10.139 | 20.389 | 2.429 | 3.230 | 2.208 | 5.211 |
| Distill HD | 9.699 | 20.062 | 2.395 | 3.211 | 2.424 | 3.642 |
| Scale HD | 9.458 | 19.967 | 2.274 | 3.050 | 2.256 | 2.974 |
| Scale HD + pyramid | 9.298 | 19.820 | 2.137 | 3.012 | 2.235 | 2.944 |
| Scale HD, XL 1280 every 4, strict color, hybrid, R8 | 8.898 | 20.873 | 2.162 | 2.401 | 1.623 | 2.163 |
| XL | 8.415 | 20.372 | 1.752 | 2.138 | 1.234 | 2.059 |
| Scale HD, XL 1280 every 4, hybrid, search, R8 | 9.024 | 22.226 | 1.954 | 2.257 | 1.381 | 2.055 |
| HD + pyramid | 9.576 | 19.888 | 2.281 | 3.110 | 2.209 | 4.284 |
| HD, XL 1280 every 4, hybrid, search, R8 | 9.047 | 22.270 | 1.961 | 2.267 | 1.380 | 2.102 |

Scale reduced mean missing foreground from 4.320 to 2.974, a 31% reduction. It improved 15 of 22 scenes on this measure. Much of the gain comes from the distant person with a raised arm in scene 9. The mean improvement ranges from 0.094 to 1.422 points if one clip is excluded. Scale slightly increased mean excess background. Adding the spatial correction improved all seven averages relative to Scale alone.

| Error | HD | Distill | Scale | Scale with XL every fourth frame and search | XL |
| --- | ---: | ---: | ---: | ---: | ---: |
| Scene 9, missing foreground | 31.16 | 18.35 | 3.51 | 0.64 | 1.52 |
| Scene 20, retained background | 13.74 | 15.01 | 14.10 | 3.09 | 0.02 |

Scene 20 has a second person assigned to the background in the labels. A meeting user might expect to keep both people visible. This is a genuine difference in the target definition.

## Can a small map locate mistakes?

The [uncertainty study](uncertainty16.md) trained a classifier using 770,048 locations. Its inputs include the mask, local opacity differences and color agreement over three neighborhoods. A hybrid score combines a position-independent network and a simple measure of nearby opacity range. A separate estimator trained to predict the benefit of XL on portraits. The hybrid score performed better on moving subjects. The scores rank risk and do not represent calibrated probabilities.

With a budget of 20% of locations on each labeled frame, a 160 × 96 hybrid map captured 64.65% of opacity error and 46.88% of large errors where the prediction had been close to zero or one. A map using only how far the mask was from either endpoint captured 58.74% and 37.32%. At this grid size a single R8 channel costs 15 KiB per HD frame. FP16 produced 64.63% and 46.86%. On the webcam reference, the simpler multiscale range measure also deserves consideration. It captured more error than the learned map.

Predicting the locations of errors does not guarantee that the second model will correct them. On 20 validation portraits a simulation substituted cached XL values at the top 20% of locations chosen by the position-independent score. Whole-frame error fell from 0.827 to 0.503 points, versus 0.467 with XL everywhere. That assumes the current XL mask is already available. A convolutional network still has to compute neighboring features to produce those pixels. The next experiment measures what happens when the expensive prediction is several frames old.

## Dual-resolution video

The [two-network renderer](dual16.js) runs exactly one segmentation network per frame. On a reference frame, full or reduced XL replaces the inexpensive pass. Its opacity and camera RGB stay in one texture. Subsequent frames use a current Small or HD mask with motion history. A second shader evaluates how much to trust the reference using color, age, and optionally the learned map or a correspondence search. The result is reconstructed using the current image. No past video image is displayed. The renderer refreshes after a resolution change, clock reversal, reset or a reference older than 250 ms.

- **XL every N** counts the reference frame within each interval. The number after XL denotes its long input edge. The two tested sizes are 1024 × 640 and 1280 × 768.
- **Ambiguity** favors uncertain opacity. **Risk** uses the learned score. **Hybrid** also gives priority to a large disagreement between the two masks. The map runs at one quarter of the coarse dimensions in each direction. The shader uses fixed training thresholds to interpolate between low and high priority. It does not sort pixels in real time.
- **Search** tries eight nearby color matches in two rings. **Patch** also tests whether surrounding colors changed. **Strict color** narrows the tolerated color mismatch.
- The reference and fused results use RGBA8 unless marked FP16. The risk map also uses RGBA8 unless marked R8. The model arithmetic is unchanged by this storage experiment.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD, XL 1024 every 4 | 9.708 | 22.878 | 2.034 | 2.438 | 1.595 | 2.336 |
| HD, XL 1024 every 4, ambiguity | 9.613 | 21.790 | 2.862 | 2.706 | 1.825 | 2.951 |
| HD, XL 1024 every 4, risk | 10.066 | 22.828 | 2.548 | 2.521 | 1.607 | 2.575 |
| HD, XL 1024 every 4, hybrid, search | 9.679 | 22.821 | 2.124 | 2.349 | 1.449 | 2.291 |
| HD, XL 1280 every 4 | 9.204 | 22.712 | 1.930 | 2.374 | 1.534 | 2.165 |
| HD, XL 1280 every 4, hybrid | 9.207 | 22.718 | 1.940 | 2.371 | 1.530 | 2.164 |
| HD, XL 1280 every 4, hybrid, search | 9.047 | 22.270 | 1.961 | 2.267 | 1.380 | 2.102 |
| Small, XL 1280 every 4, hybrid, search | 9.339 | 23.081 | 2.205 | 2.209 | 1.191 | 2.201 |
| HD, XL 1280 every 4, hybrid, strict color | 8.939 | 20.950 | 2.179 | 2.428 | 1.630 | 2.250 |
| HD, XL 1280 every 4, hybrid, patch | 9.108 | 21.669 | 2.271 | 2.438 | 1.648 | 2.215 |
| HD, XL 1280 every 4, hybrid, search, patch | 8.951 | 20.973 | 2.299 | 2.408 | 1.629 | 2.193 |
| HD, XL 1024 every 4, hybrid, patch | 9.483 | 21.759 | 2.377 | 2.472 | 1.685 | 2.355 |
| HD, XL 1280 every 4, search | 9.018 | 22.081 | 1.950 | 2.273 | 1.391 | 2.108 |
| HD, XL 1280 every 4, search, FP16 | 9.023 | 22.045 | 1.952 | 2.273 | 1.391 | 2.109 |
| HD, XL 1280 every 8, hybrid, search | 9.288 | 21.596 | 1.891 | 2.452 | 1.551 | 2.431 |
| HD, XL 1280 every 2, hybrid, search | 8.805 | 21.770 | 2.084 | 2.197 | 1.277 | 2.061 |

The Scale HD version with search closed about 88% of the whole-frame error gap between HD and XL. It improved whole-frame error in 15 scenes relative to HD. It improved fast edges in only five. Its whole-frame score was 5.6% above XL and its moving-edge score was 9.1% above XL. Strict color brought fast error down to 20.873 compared with 20.372 for XL, while raising whole-frame error to 2.401.

Search with no learned map scored 2.273 overall. Adding the hybrid map gave 2.267, with slightly worse fast motion. The map has greater potential for choosing **where to recompute** a fresh prediction than for choosing where to trust an old one. The current method still runs the full XL graph on reference frames. It does not skip spatial tiles inside that graph.

Switching the cached and fused values from 8 to 16 bits changed the whole-frame score from 2.2727 to 2.2733 with the same search. Switching the risk map alone from RGBA8 to R8 gave identical reported scores. A longer refresh period can reduce the average work but does not remove the expensive frame itself.

## Integer arithmetic and memory traffic

The [kernel experiments](kernels16.md) independently timed the graph, the worker and accuracy on individual frames. The following comparisons preserve history and score at video resolution. **WebGPU beta 15** uses the existing 26 packed layers. **WebGPU compact** stores ten additional activation maps as bytes. **WebGPU extended** also uses packed integer dot products for ten depthwise layers and a penultimate convolution, and directly connects the two pairs of decoder convolutions. The final RGB computation, some activations, residuals and scaling still use floating point. The model file is unchanged. These are packed operations in the shader code. We did not inspect the native instructions emitted by the driver.

Each bounded input uses all 256 levels. Four lanes fit into a 32-bit word. The depthwise shader groups four spatial taps for each channel, packs them in registers and accumulates signed byte products in 32-bit integers. Zero padding and bias offsets are handled explicitly. The final unbounded features are left in floating point. Kernel selection still requires WebGPU, half-float support, packed 8-bit dot products and the supported Small graph layout.

| Model | Edge | Fast | Stable | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, WebGPU beta 15 | 12.044 | 24.994 | 2.749 | 2.844 | 1.256 | 5.126 |
| HD, WebGPU beta 15 | 9.850 | 20.143 | 2.437 | 3.147 | 2.138 | 4.758 |
| Small, WebGPU compact | 12.058 | 25.061 | 2.754 | 2.846 | 1.262 | 5.138 |
| HD, WebGPU compact | 9.877 | 20.180 | 2.450 | 3.153 | 2.161 | 4.744 |
| Small, WebGPU extended | 12.027 | 24.965 | 2.732 | 2.807 | 1.179 | 5.268 |
| HD, WebGPU extended | 9.797 | 20.082 | 2.422 | 3.012 | 1.904 | 4.734 |
| Scale HD, WebGPU extended | 9.476 | 20.012 | 2.236 | 2.929 | 1.971 | 3.109 |

On labeled frames, the extended Small graph reduced whole-frame error from 2.844 to 2.807 and increased missing foreground from 5.126 to 5.268. On the independent webcam clips the error relative to the offline model went from 2.666 to 2.688. The strongest HD result used the Scale encoder with the extended graph. It beat the original WebGPU HD model on all seven mean errors. Against the extended HD kernels with original weights, it improved six measures and increased retained background from 1.904 to 1.971 points. The HD WebGPU models are research cases. The production renderer chooses among supported backends and sizes based on capability and measured cost.

A final comparison loaded the production kernel file in place of the benchmark shader generator. All 78 per-scene results matched at the recorded precision, including the Small model, HD and Scale HD across the 22 labeled clips and four webcam recordings. Only Small is used with the new kernels in the app. This checks agreement between two implementations of the same algorithm. It does not imply pixel-by-pixel agreement with the previous beta.

The HD graph measured 10.13 ms versus 15.87 ms for the prior packed model in the same portrait series. The [worker comparison](kernels16-worker.csv) included image transfer, history, background exclusion, blur and compositing at 1080p. In both orders at 448 and 512 the extended path was faster. Four-bit storage required unpacking and offered little extra speed at a measurable quality cost. No part of this study measured physical memory bus traffic. Reductions in logical tensor size and measured frame time are separate observations.

## Independent webcam and portrait tests

| Model | Edge | Fast | Stable | Whole | Excess | Missing | Spots |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, WebGPU beta 15 | 12.307 | 20.583 | 0.973 | 2.666 | 0.942 | 0.670 | 0.969 |
| HD, WebGPU beta 15 | 10.903 | 18.853 | 0.708 | 3.061 | 1.589 | 0.639 | 4.459 |
| Small, WebGPU compact | 12.307 | 20.595 | 0.972 | 2.667 | 0.942 | 0.671 | 0.894 |
| HD, WebGPU compact | 10.910 | 18.853 | 0.698 | 3.056 | 1.595 | 0.621 | 4.550 |
| Small, WebGPU extended | 12.331 | 20.622 | 0.964 | 2.688 | 0.941 | 0.708 | 1.105 |
| HD, WebGPU extended | 10.919 | 18.910 | 0.750 | 2.907 | 1.322 | 0.737 | 4.224 |
| Scale HD, WebGPU extended | 10.934 | 18.916 | 0.753 | 2.969 | 1.383 | 0.749 | 4.592 |
| HD | 10.929 | 18.774 | 0.673 | 2.991 | 1.537 | 0.582 | 4.498 |
| Scale HD | 10.910 | 18.770 | 0.688 | 2.950 | 1.460 | 0.618 | 4.319 |
| Distill HD | 10.891 | 18.747 | 0.679 | 2.913 | 1.456 | 0.561 | 4.078 |
| XL | 11.331 | 18.358 | 0.515 | 2.293 | 0.897 | 0.082 | 2.861 |
| HD, XL 1280 every 4, hybrid, search | 11.289 | 21.536 | 0.928 | 2.411 | 0.998 | 0.182 | 2.612 |
| Scale HD, XL 1280 every 4, strict color, hybrid, R8 | 10.976 | 18.973 | 0.744 | 2.410 | 0.969 | 0.300 | 3.101 |
| Small, XL 1280 every 4, hybrid, search | 11.458 | 21.740 | 1.140 | 2.385 | 0.930 | 0.205 | 1.929 |
| Scale HD, XL 1280 every 4, hybrid, search, R8 | 11.287 | 21.535 | 0.928 | 2.405 | 0.990 | 0.183 | 2.545 |

The stricter color test was the best dual-resolution candidate for movement on these four webcam clips. It reduced moving-edge disagreement from 21.535 to 18.973 compared with searching around the previous reference, but lost more foreground. Among the extended WebGPU HD models, the original encoder scored better on spots. Small with compact storage had the lowest spot error across all versions. With WebGL the spots favored Distill over Scale. There is no consistent advantage to replacing the weights across all scenes.

The [portrait comparison](measurements/portraits16.csv) uses 18 annotated stills with a 1080p output cap and fresh history for each image. Lower is better. Scale helped whole-frame opacity and kept essentially the same outline error. XL retained a large advantage on these stills.

| Model | Edge | Whole | Excess | Missing |
| --- | ---: | ---: | ---: | ---: |
| HD | 6.861 | 1.657 | 0.917 | 0.606 |
| Distill HD | 6.883 | 1.703 | 0.986 | 0.572 |
| Scale HD | 6.860 | 1.568 | 0.826 | 0.572 |
| XL | 5.208 | 0.793 | 0.010 | 1.381 |

## Total cost of producing protected video

The [worker benchmark](burst15.js) runs the same processing modules used by the camera, loaded with [local test overrides](trial16.mjs). The input is the first full 1920 × 1080 frame of webcam clip 6. It repeats as a cloned VideoFrame. Each sample covers eight transfers, predictions, history updates and blur composites with a completion check on the last frame. These are medians of batch averages in milliseconds per output frame, after 16 warmup frames. Each level ran for at least 1.05 seconds and five batches. The three series were WebGL finalists, WebGPU and remaining WebGL models. B reverses the order of the models in A within each series. The [raw timings](measurements/worker16.csv) include batch counts and 90th percentiles.

These measurements capture throughput. They average away the cost of the periodic XL frames. They also miss some content-dependent work in a moving scene. The 33.33 ms period at 30 fps includes more work than preparing a processed image. The on-screen tests below measure what arrives at the receiver.

| Model | Low A | Low B | Very high A | Very high B |
| --- | ---: | ---: | ---: | ---: |
| HD | 15.86 | 13.26 | 18.40 | 13.84 |
| Scale HD | 14.32 | 13.42 | 14.65 | 13.69 |
| Scale HD + pyramid | 15.89 | 13.62 | 14.26 | 13.98 |
| Scale HD, XL 1280 every 4, strict color, hybrid, R8 | 17.24 | 17.09 | 17.71 | 17.14 |
| HD, XL 1280 every 4, hybrid, search | 16.79 | 17.39 | 17.16 | 17.32 |
| HD, XL 1280 every 4, search | 17.34 | 18.63 | 17.53 | 17.18 |
| Small, XL 1280 every 4, hybrid, search | 12.89 | 12.91 | 13.22 | 13.21 |
| HD, XL 1280 every 4, hybrid, strict color | 19.73 | 19.77 | 20.91 | 19.77 |
| XL | 28.29 | 28.38 | 29.64 | 30.05 |
| Small, WebGPU beta 15 | 10.70 | 11.44 | 10.96 | 11.02 |
| Small, WebGPU compact | 9.88 | 10.15 | 10.05 | 11.86 |
| Small, WebGPU extended | 8.56 | 8.71 | 8.55 | 8.53 |
| HD, WebGPU beta 15 | 19.27 | 20.44 | 19.79 | 19.11 |
| HD, WebGPU compact | 16.77 | 16.87 | 17.09 | 17.52 |
| HD, WebGPU extended | 13.74 | 14.75 | 13.99 | 15.60 |
| Scale HD, WebGPU extended | 17.68 | 13.54 | 16.64 | 14.65 |
| Context HD | 14.40 | 15.00 | 12.91 | 15.21 |
| Motion HD | 12.86 | 14.74 | 13.07 | 15.88 |
| Retain HD | 12.86 | 15.01 | 13.11 | 14.93 |
| Distill HD | 12.44 | 14.59 | 12.90 | 14.55 |
| HD, XL 1024 every 4 | 15.16 | 17.81 | 16.48 | 17.65 |
| HD, XL 1024 every 4, ambiguity | 14.29 | 16.09 | 14.34 | 15.41 |
| HD, XL 1024 every 4, risk | 16.13 | 15.10 | 14.91 | 18.07 |
| HD, XL 1024 every 4, hybrid, search | 14.26 | 15.40 | 14.54 | 15.46 |
| HD, XL 1280 every 4 | 16.23 | 16.94 | 16.65 | 17.02 |
| HD, XL 1280 every 4, hybrid | 15.95 | 16.98 | 18.29 | 16.97 |
| HD, XL 1280 every 4, hybrid, patch | 18.57 | 18.79 | 19.21 | 17.65 |
| HD, XL 1280 every 4, hybrid, search, patch | 18.42 | 17.48 | 19.23 | 17.02 |
| HD, XL 1024 every 4, hybrid, patch | 16.56 | 16.26 | 15.83 | 16.35 |
| HD, XL 1280 every 4, search, FP16 | 17.39 | 17.78 | 20.40 | 18.01 |
| HD, XL 1280 every 8, hybrid, search | 15.09 | 15.84 | 15.84 | 17.56 |
| HD, XL 1280 every 2, hybrid, search | 20.35 | 20.09 | 21.32 | 20.84 |
| Scale HD, XL 1280 every 4, hybrid, search, R8 | 17.52 | 17.02 | 17.79 | 17.04 |
| HD + pyramid | 13.84 | 13.95 | 13.68 | 13.86 |
| HD, XL 1280 every 4, hybrid, search, R8 | 17.04 | 17.33 | 17.18 | 17.31 |

The repeated worker checks agree on the relative value of the extra byte kernels. With Low blur, Small took 8.56 and 8.71 ms per frame with the extended graph, compared with 10.70 and 11.44 ms in the paired beta 15 trials. The extended implementation took 13.74 and 14.75 ms for HD, compared with 19.27 and 20.44 ms. The two earlier [Small comparison series](kernels16.md) give another set of measurements at 448 and 512. Changes between runs of the same graph are larger than some differences between models.

## What the receiver displayed

The [call harness](play.js) connects two local Edge contexts over WebRTC and runs both video pipelines on the same laptop. The sender captures a 30 fps 1920 × 1080 loop of the ten-second [headset clip](webcam.md) through the browser's fake camera. The test requests Low blur, 3.5 Mbps maximum and 30 fps. It starts timing after a two-second warmup. It does not use Internet relays. Processing and transmission overlap, and the receiver competes for the same hardware.

Each case pins the output to 1080p inside the test. Final decoded size and minimum height across sampled receiver frames must both confirm 1080p. In a real meeting the app can step down. Results below measure short calls and cannot establish sustained performance, mobile behavior or Internet quality.

- **Worker**, **Preview**, **Encoded**, **Decoded** and **Displayed** are frames per second. The first counts processed frames returned to the camera controller. Preview counts video callbacks. Encoded and decoded come from RTP counters. Displayed uses the change in total video frames less dropped frames in the receiver video element.
- **Gaps** counts intervals of at least 100 ms between expected display times observed by receiver video callbacks. A busy page can miss a callback. This measure can include scheduling delays.
- **Buffer** is the mean jitter buffer delay in milliseconds per emitted frame. **Show** measures expected display time minus receive time on the receiver in milliseconds. Its median and 95th percentile exclude source capture, sender processing and transit.
- The [complete call measurements](measurements/call16.csv) also contain startup, codec, encode and decode times, frame spacing, drop counts and fraction of XL reference frames. A comparison of different pipeline stages can differ by a few frames at sample boundaries.

### VP8 with WebGPU

Each run lasted 12.5 seconds. The second group repeats the same cases in reverse order.

| Model | Worker | Preview | Encoded | Decoded | Displayed | Gaps | Buffer | Show p50 | Show p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, WebGPU beta 15 | 28.32 | 27.20 | 25.64 | 25.40 | 24.28 | 14 | 65.22 | 110.20 | 166.10 |
| Small, WebGPU compact | 29.92 | 29.92 | 29.49 | 29.49 | 29.17 | 0 | 22.24 | 60.30 | 74.80 |
| Small, WebGPU extended | 30.00 | 29.52 | 29.01 | 29.01 | 28.77 | 0 | 42.42 | 79.30 | 103.70 |
| HD, WebGPU beta 15 | 29.98 | 29.98 | 29.62 | 29.54 | 27.70 | 2 | 28.18 | 72.30 | 102.10 |
| HD, WebGPU extended | 29.76 | 29.28 | 28.29 | 28.21 | 27.33 | 4 | 49.94 | 87.60 | 129.80 |
| Scale HD, WebGPU extended | 29.92 | 29.68 | 29.09 | 29.00 | 28.45 | 2 | 31.40 | 70.00 | 92.20 |
| Scale HD, WebGPU extended | 29.27 | 28.95 | 27.48 | 27.56 | 25.80 | 5 | 66.09 | 110.30 | 146.50 |
| HD, WebGPU extended | 29.84 | 29.52 | 28.84 | 28.92 | 28.60 | 4 | 54.15 | 93.10 | 132.10 |
| HD, WebGPU beta 15 | 28.80 | 27.92 | 27.40 | 27.48 | 24.53 | 17 | 138.40 | 181.40 | 272.90 |
| Small, WebGPU extended | 30.00 | 29.92 | 29.57 | 29.57 | 29.01 | 0 | 17.57 | 52.70 | 70.20 |
| Small, WebGPU compact | 30.00 | 29.92 | 29.49 | 29.48 | 29.08 | 0 | 22.13 | 57.30 | 75.90 |
| Small, WebGPU beta 15 | 30.00 | 30.08 | 29.49 | 29.41 | 28.69 | 1 | 21.42 | 56.90 | 76.70 |

In the 12.5-second comparison Small with compact storage displayed 29.08 to 29.17 fps. The extended graph displayed 28.77 to 29.01 fps. Both cleared 29.9 processed fps in this comparison and neither recorded a gap in either trial. The old graph varied from 24.28 to 28.69 displayed fps. The difference between compact and extended playback is small compared with the variation in the control. The extended graph had consistently lower worker cost. Its quality tradeoff is slightly less retained background and slightly more missing foreground on the labeled examples.

### VP8 with WebGL

Each run lasted 12.5 seconds. The last four rows are follow-up measurements.

| Model | Worker | Preview | Encoded | Decoded | Displayed | Gaps | Buffer | Show p50 | Show p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 29.44 | 29.28 | 27.88 | 27.96 | 26.68 | 2 | 24.71 | 63.00 | 79.80 |
| Scale HD | 27.92 | 25.84 | 24.69 | 24.77 | 21.97 | 30 | 100.23 | 149.30 | 196.10 |
| Scale HD, XL 1280 every 4, strict color, hybrid, R8 | 28.48 | 27.92 | 27.33 | 27.41 | 24.69 | 15 | 92.10 | 134.00 | 191.30 |
| Small, XL 1280 every 4, hybrid, search | 29.92 | 29.36 | 27.89 | 27.73 | 27.33 | 3 | 65.67 | 104.70 | 136.50 |
| HD, XL 1280 every 4, hybrid, search | 29.44 | 28.72 | 27.01 | 27.09 | 25.09 | 10 | 58.18 | 105.70 | 143.50 |
| Scale HD, XL 1280 every 4, hybrid, search, R8 | 29.27 | 29.11 | 27.80 | 27.57 | 25.01 | 8 | 84.01 | 125.50 | 165.50 |
| XL | 21.44 | 19.84 | 16.77 | 16.62 | 14.46 | 60 | 219.30 | 282.40 | 359.40 |
| HD, XL 1280 every 2, hybrid, search | 26.00 | 23.76 | 22.13 | 22.13 | 18.93 | 39 | 112.59 | 173.60 | 219.10 |
| HD, XL 1280 every 8, hybrid, search | 27.68 | 25.60 | 23.98 | 23.74 | 21.74 | 29 | 102.25 | 154.70 | 202.70 |
| Scale HD + pyramid | 29.92 | 29.76 | 28.61 | 28.60 | 27.73 | 2 | 33.23 | 69.40 | 96.50 |
| HD, XL 1280 every 4, hybrid, strict color | 27.20 | 25.92 | 24.45 | 24.45 | 21.09 | 27 | 108.21 | 153.00 | 220.70 |

The two-network cases with a four-frame period ran XL on 25.00% to 25.14% of completed frames in the initial VP8 series. The lowest end-to-end cost among those cases came from Small with XL and search. Its 95th percentile interval between processed frames was 48.7 ms. Even with a 12.9 ms average processing cost in the worker comparison, that exceeded a 33.3 ms frame period. Full XL reached 151.7 ms on the same interval measure.

Changing HD from one XL update every four frames to one every two reduced mean whole-frame error from 2.267 to 2.197. At that cadence it reached 18.93 displayed fps. At the eight-frame setting it displayed 21.74 fps and error rose to 2.452. The latter used XL on 13.01% of frames. The 250 ms timeout can trigger a refresh before the scheduled frame. Refresh frequency by itself did not predict smoothness.

Scale with the pyramid ran at 27.73 displayed fps, with the lowest fast-edge error among the WebGL candidates here. Its whole-frame error was 3.012. A single run cannot establish that adding the pyramid will speed up the same encoder.

### H.264

These runs lasted 16 seconds per model. We requested H.264 explicitly and checked the selected codec in the RTP report.

| Model | Worker | Preview | Encoded | Decoded | Displayed | Gaps | Buffer | Show p50 | Show p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, WebGPU beta 15 | 30.00 | 29.87 | 29.34 | 29.35 | 28.35 | 1 | 13.67 | 42.90 | 62.90 |
| Small, WebGPU extended | 30.00 | 29.81 | 28.85 | 28.73 | 26.54 | 1 | 20.64 | 56.80 | 92.60 |
| Scale HD, WebGPU extended | 29.81 | 29.12 | 28.65 | 28.60 | 27.91 | 4 | 48.60 | 81.30 | 124.80 |
| Scale HD, XL 1280 every 4, strict color, hybrid, R8 | 26.43 | 24.81 | 23.67 | 23.41 | 20.04 | 39 | 85.69 | 129.90 | 176.70 |
| Scale HD, XL 1280 every 4, hybrid, search, R8 | 29.43 | 28.50 | 26.41 | 26.35 | 24.66 | 14 | 53.38 | 89.30 | 128.00 |
| Small, XL 1280 every 4, hybrid, search | 26.25 | 25.12 | 22.29 | 22.10 | 18.73 | 43 | 102.43 | 142.10 | 233.10 |
| XL | 19.56 | 17.31 | 14.18 | 13.99 | 10.68 | 74 | 150.92 | 230.00 | 322.00 |

Edge reported the AMD H.264 encoder via Media Foundation in all seven runs. Mean decode time was 3.26 to 5.37 ms, but encode time reached 36.07 ms and presentation was uneven. Small with an XL refresh every fourth frame displayed just 18.73 fps, down from 27.33 fps in the VP8 run. Those single runs can be affected by other load. Hardware acceleration alone did not close the gap to 30 displayed fps. A codec change would need repeated tests across other systems.

## Frame delivery

We kept HD and the original encoder on WebGL for the first screen. Each test changed one behavior. **Request first** moves the manual canvas request before presenting the bitmap. **Auto capture** lets the browser choose when to capture. The fence interval changes the GPU completion sampling frequency. **Paced** delays part of the capture loop to even out processing intervals. **60 fps cap** changes the sender ceiling while keeping the original 30 fps camera. The two buffer targets apply to the receiving video track. **Generator** writes the protected VideoFrame to a track generator instead of capturing a bitmap canvas.

The first nine runs, including two controls, lasted 8.2 seconds each. The generator ran for 11 seconds.

| Model | Worker | Preview | Encoded | Decoded | Displayed | Gaps | Buffer | Show p50 | Show p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD | 28.53 | 27.44 | 25.32 | 24.95 | 23.73 | 10 | 63.21 | 108.60 | 148.00 |
| HD, request first | 29.75 | 29.51 | 28.85 | 28.85 | 27.87 | 2 | 33.33 | 73.50 | 98.30 |
| HD, auto capture | 28.77 | 27.43 | 26.18 | 26.18 | 25.08 | 9 | 90.74 | 129.10 | 187.90 |
| HD, fence every 8 | 29.02 | 27.68 | 25.57 | 25.57 | 23.50 | 10 | 39.21 | 87.20 | 146.50 |
| HD, paced | 28.27 | 28.02 | 27.11 | 27.00 | 25.42 | 5 | 18.47 | 65.40 | 93.90 |
| HD, 60 fps cap | 28.53 | 27.43 | 24.83 | 24.95 | 23.37 | 14 | 69.03 | 110.20 | 146.30 |
| HD, 0 ms target | 27.79 | 25.84 | 23.73 | 23.60 | 21.78 | 19 | 75.35 | 118.40 | 183.00 |
| HD, 45 ms target | 28.90 | 27.68 | 25.32 | 25.20 | 23.38 | 11 | 85.07 | 131.40 | 162.10 |
| HD | 29.27 | 28.41 | 26.55 | 26.42 | 24.72 | 7 | 55.57 | 99.70 | 133.30 |
| HD, generator | 21.54 | 21.54 | 21.60 | 21.69 | 21.60 | 3 | 43.57 | 81.70 | 109.30 |

The generator tracked its processed frames closely but processed only 21.54 fps. A zero buffer target did not eliminate measured delay. Pacing reduced the median post-receive time to 65.4 ms in its trial. Requesting capture earlier looked most promising for throughput, so we tested it against the current sequence twice, reversing order. These follow-ups lasted 10.2 seconds.

| Model | Worker | Preview | Encoded | Decoded | Displayed | Gaps | Buffer | Show p50 | Show p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD, request first | 28.24 | 27.45 | 26.23 | 26.24 | 24.08 | 19 | 92.39 | 122.70 | 192.10 |
| HD | 30.00 | 29.71 | 28.89 | 28.79 | 26.83 | 2 | 22.77 | 65.00 | 89.60 |
| Small, WebGPU extended | 30.00 | 29.31 | 28.60 | 28.60 | 27.82 | 1 | 32.16 | 72.70 | 89.20 |
| Small, WebGPU extended, request first | 30.00 | 29.80 | 29.57 | 29.46 | 27.60 | 2 | 19.91 | 58.00 | 92.80 |
| Small, WebGPU extended, request first | 29.99 | 29.90 | 28.69 | 28.59 | 27.71 | 0 | 31.49 | 66.10 | 89.70 |
| Small, WebGPU extended | 29.90 | 29.61 | 23.41 | 23.21 | 22.82 | 5 | 38.88 | 67.40 | 98.50 |
| HD | 29.69 | 29.01 | 28.58 | 28.68 | 27.31 | 2 | 63.64 | 100.10 | 145.70 |
| HD, request first | 29.90 | 29.90 | 29.67 | 29.57 | 29.18 | 1 | 14.28 | 50.70 | 66.30 |

The earlier request lost to standard HD by 2.75 fps in one order and beat it by 1.87 fps in the other. With extended Small it was 0.22 fps slower in one order and 4.89 fps faster in the other. In the lowest Small control, the worker still returned 29.90 fps but RTP encoded only 23.41 fps. In several trials a nearly full preview rate coincided with frame losses later in the call. More GPU throughput alone cannot resolve all of these losses.

We retained the existing capture path. None of the changes consistently improved presentation in both orders. Only the strongest initial candidate was retested. This screen cannot rule out smaller gains from pacing or a different generator implementation.

## Next experiments

1. Keep the faster byte kernels. Profile the remaining large intermediate writes and the final upsampling stage with hardware counters where available. Preserve integer data between compatible stages before packing any more values into four bits.
2. Use the error map to choose small regions for a fresh high-resolution correction. Train that correction on current-frame features and the age and disagreement of earlier predictions. Include hard cuts, fast hands, small people and several people in the same scene. Charge the timing budget for selecting regions, reading neighboring features and assembling the updated result.
3. Test longer sequences with high-resolution ground truth from a separate source. Repeat calls on two physical machines, record frame identity at both ends and measure capture-to-display latency. That would separate picture quality, stale frames and shared laptop load more reliably than a single local loopback.

## Reproduction

The [earlier setup](MULTI.md#reproduction) covers the Edge runner, external weights, labeled clips, and the private training cache. Run the [encoder](encoder16.md) and [uncertainty](uncertainty16.md) recipes and keep their output under `HD/round16`. Copy `protect.json` from `HD/round15` into that directory for the pyramid comparison. The [kernel study](kernels16.md) requires the local Git history of beta 15. Use Node with the package scripts from the meet directory. Set `CHROME_PATH`, `PLAYWRIGHT_PATH`, `HD`, `XL_WEIGHTS` and `DEEP` as in the earlier setup. The [webcam fixture instructions](webcam.md#reproduction) provide the replay source. Keep media, fitted weights and raw logs outside the web root.

For example, the commands below compare the faster WebGPU path to the two-network renderer in separate calls. Each CSV contains the full case identifiers. Use the same settings for VP8, with `PREFER_H264` cleared. Set it to `1` with a duration of 16000 ms for the H.264 comparison.

~~~powershell
$env:LAB = "$env:HD/round16"
$env:BURST16 = "$env:HD/round15"
$env:TEST_CAMERA = "$env:LAB/meeting.y4m"
ffmpeg -nostdin -v error -threads 2 -i "$env:BURST16/data/6.mp4" -an -pix_fmt yuv420p -f yuv4mpegpipe "$env:TEST_CAMERA"
$env:OUTPUT = 'bitmap'
$env:HD_OUTPUT = '1'
$env:PIN_OUTPUT15 = '1'
$env:RUNS = '1'
$env:SUITE = 'call'
$env:DURATION_MS = '12500'
$env:CASES = 'v640_deep_streamHold~stock~single~~eScale+all8,v640_deep_streamHold~stock~single~~eScale+k4full+hybrid+flow+red'
npm run --silent bench:hd | Tee-Object "$env:LAB/example.log"

$env:SUITE = 'burst'
$env:DURATION_MS = '1050'
$env:RUNS = '2'
npm run --silent bench:hd | Tee-Object "$env:LAB/timeExample.log"

$env:RUNS = '1'
$env:SUITE = 'video'
$env:DIRECT_FIXTURES = '1'
$env:BATCH_VIDEO = '1'
$env:FIXTURES_ROOT = $env:HD
$env:CLIPS15 = '1'
$env:CASES = 'v640_deep_streamHold~stock~single~~control,v640_deep_streamHold~stock~single~~eScale+k4full+hybrid+flow+red,v1280_xl_streamHold~stock~single~~control'
npm run --silent bench:hd | Tee-Object "$env:LAB/videoExample.log"

$env:CLIPS15 = '0'
$env:PROBES15 = '1'
$env:FIXTURES_ROOT = "$env:BURST16/data/hd"
$env:PHOTO_ROWS = ($(foreach ($clip in 6,12,13,14) {
  foreach ($frame in 0..7) { 200000 + 1000 * $clip + $frame }
}) -join ',')
npm run --silent bench:hd | Tee-Object "$env:LAB/realExample.log"
python -B benchmarks/hd/round16.py
~~~

For quality runs, group WebGPU cases by kernel type in separate commands. Use `gpu` for beta 15, `packed` for compact and `all8` for extended. Use `shipped` to verify production code against the extended variant in this revision. For stills, start with a clean shell, set the shared paths and use `SUITE=mask`, `HD_OUTPUT=1`, `OUTPUT=bitmap` and `FIXTURES_ROOT` pointing to the independent portrait set. Use the same cases as in the portrait CSV. The [collector](round16.py) expects only successful runs of these types in `LAB/*.log`. Prefix the four-clip video runs with `real`. It writes aggregate measurements and paired comparisons under `LAB/measured`. It checks that call outputs remained at 1080p and that the per-scene means agree with the overall video scores.
