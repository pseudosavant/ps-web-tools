# Learning a correction for a 960 × 576 texture

The [beta 17 comparison](STUDY17.md) found that the Motion network could run on a smaller grid before the final 1080p blend. Its training loss was evaluated directly on camera pixels. This study trains through both steps. The network still uses the [same GLSL generator](local17.js), so replacing coefficients at a fixed size adds no shader operations.

## From a camera pixel to four corrections

The [feature builder](staged18-data.py) draws fixed locations on a 1920 × 1080 output grid. For portraits, the output and intermediate grid dimensions rotate together. Each location selects the four neighboring texel centers on the 960 × 576 grid. Each center gets its own color, guided opacity, uncertainty and ring statistics from the [existing feature extractor](local17-data.py).

For moving footage the coarse opacity first passes through the released [streamHold recurrence](../../longpipe-history.js). The training implementation uses the [same cell weights](motion-next-weights.js), neighborhood radii, nine cut probes, quiet-edge hold and half-precision recurrent storage. History resets at each clip boundary. This is an offline approximation. The encoder taps are cached, input colors come from the training resize, and decoder arithmetic and texture filtering can differ on a browser GPU. The clips contain consecutive frames with no dropped inputs.

The [trainer](staged18.py) rounds the intermediate RGB to eight bits. It uses those colors and the original camera color to compute four positive weights. Each is the bilinear weight divided by one plus 45 times the squared RGB distance. The weights sum to one. The network changes opacity at each intermediate center. The forward pass rounds each corrected opacity to eight bits before applying the four weights. Backpropagation passes the gradient through rounding as if it were the identity. Validation also rounds the final output to eight bits.

## Sources and separation

The training split uses the same 31 labeled movement clips, eight webcam clips and 160 photographs as [beta 17](local17.md). Validation has six labeled clips, two webcams and 20 photographs. All fitted coefficients, training arrays and source images stay in private research storage. The [video dataset terms](real-motion.md#data-and-separation) include noncommercial restrictions.

The [extractor](staged18-source.py) reads the pinned [VRM-10K shard](https://huggingface.co/datasets/xsourse/VRM-10K/tree/f13afb2a856c96694b89b34d49584d834077c6bd/data). It selects the same eight frames and crops as the [joint encoder cache](joint.md), combining every labeled object before resizing. It checks the source digest and excludes reserved test videos and foreground IDs. Resizing the recovered RGB and opacity to 640 × 384 must reproduce the original training images pixel for pixel. The higher-resolution training path uses the original crop, whose size varies by scene. Some crops are smaller than the intermediate grid. The webcam labels are 1080p estimates from Robust Video Matting, with the limitations described in the [webcam study](webcam.md).

Each video contributes 1,536 sampled positions across all frames. Each still contributes 1,024. Seven equal groups favor entries, exits, uncertain predictions, steady uncertain regions, background errors, foreground errors and difficult subjects near the left and right margins. Empty groups fall back to uniform sampling. For stills, fractional labels supply both motion groups. The last eighth of each sample is always uniform. The cache stores features and guidance weights as half floats.

## Training comparisons

Frozen controls reuse the four beta 17 Motion, Rapid, Balanced and Tiny fits on the new grid, plus guidance without a learned correction. Motion, Rapid and Balanced retain their earlier layer widths and loss settings when retrained here. Plain and Both use identical starting weights, sampling, dimensions and update counts. Both adds a directional penalty for opacity missing on entry and opacity left behind on exit. Trail puts more weight on exit errors. Anchor adds a penalty for worsening a good initial estimate. Calm and Swift start from Balanced and Motion respectively. The remaining fits vary the number of rings, features and hidden units or the uncertainty threshold.

Each fit uses 900 Adam updates with 1,536 pairs per batch. Of every five updates, two draw labeled video, one draws webcam data and two draw portraits. A portrait uses duplicate frames with no temporal loss. Only pairs where at least one correction can change the output by more than 0.001 are eligible for training. Validation retains all samples. Every 150 updates the same criterion combines absolute, uniform, peripheral, near-binary and fractional-label errors. Video adds moving-edge error, entry loss, trailing opacity and stable-region flicker. The webcam contribution is weighted by 0.8 because its labels are estimates.

## What changed on validation clips

All errors are absolute opacity percentage points. Lower is better. Each row uses the same locations across models. The first five rows are frozen. The new training took 151 seconds for 15 candidates and five controls on two CPU threads, excluding data preparation. These are validation measurements used to select checkpoints. The test clips stay out of that decision.

Mixed uses all sampled locations. Uniform uses only the last eighth. Fast measures the new frame when the label changes by at least 64 of 255. Stable measures the absolute change in residual error when the label changes by at most two. Entry counts missing opacity after a rise of 64 or more. Trail counts excess after a fall of 64 or more. The first six error columns use labeled video. The last column is the uniform portrait sample.

| Model | Parameters | Mixed | Uniform | Fast | Stable | Entry | Trail | Webcam fast | Webcam stable | Stills |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Guided | 0 | 25.99 | 5.67 | 20.67 | 6.44 | 16.28 | 16.01 | 17.29 | 2.00 | 0.734 |
| 17 Motion | 481 | 24.26 | 5.60 | 18.08 | 6.59 | 13.51 | 14.29 | 16.49 | 1.80 | 0.611 |
| 17 Rapid | 481 | 24.46 | 5.65 | 17.77 | 6.64 | 13.73 | 13.82 | 16.25 | 2.00 | 0.646 |
| 17 Balanced | 481 | 23.83 | 5.52 | 18.88 | 6.52 | 14.01 | 14.31 | 17.67 | 1.31 | 0.576 |
| 17 Tiny | 113 | 24.68 | 5.57 | 19.04 | 6.54 | 14.56 | 14.79 | 16.78 | 1.83 | 0.629 |
| Motion | 481 | 23.46 | 5.55 | 18.70 | 6.58 | 14.07 | 13.43 | 18.12 | 1.35 | 0.586 |
| Rapid | 481 | 23.48 | 5.59 | 17.95 | 6.71 | 13.55 | 12.98 | 17.81 | 1.62 | 0.585 |
| Balanced | 481 | 23.40 | 5.55 | 20.23 | 6.37 | 14.79 | 13.50 | 20.22 | 1.05 | 0.576 |
| Plain | 481 | 23.41 | 5.55 | 19.97 | 6.43 | 14.47 | 13.70 | 19.75 | 1.09 | 0.578 |
| Both | 481 | 23.46 | 5.52 | 19.71 | 6.46 | 14.37 | 13.19 | 19.63 | 1.16 | 0.575 |
| Trail | 481 | 23.35 | 5.50 | 19.48 | 6.47 | 15.00 | 12.60 | 19.49 | 1.14 | 0.571 |
| Anchor | 481 | 23.38 | 5.52 | 19.16 | 6.51 | 14.04 | 13.59 | 19.34 | 1.16 | 0.566 |
| Calm | 481 | 23.43 | 5.53 | 19.14 | 6.47 | 13.81 | 13.77 | 19.35 | 1.10 | 0.568 |
| Swift | 481 | 23.22 | 5.51 | 18.65 | 6.58 | 13.34 | 13.44 | 19.20 | 1.22 | 0.545 |
| Compact | 217 | 23.66 | 5.54 | 20.05 | 6.39 | 14.26 | 13.37 | 19.66 | 1.21 | 0.577 |
| Tiny | 113 | 23.71 | 5.53 | 20.33 | 6.40 | 14.92 | 13.59 | 19.88 | 1.27 | 0.563 |
| Pair | 265 | 23.50 | 5.51 | 19.74 | 6.47 | 14.54 | 13.63 | 20.12 | 1.20 | 0.576 |
| Narrow | 241 | 23.54 | 5.52 | 19.66 | 6.49 | 13.94 | 13.15 | 19.23 | 1.26 | 0.575 |
| Sparse | 361 | 23.37 | 5.52 | 19.50 | 6.50 | 14.15 | 13.25 | 19.57 | 1.14 | 0.563 |
| Wide | 609 | 23.38 | 5.57 | 19.15 | 6.50 | 13.69 | 13.10 | 19.30 | 1.30 | 0.582 |

The tradeoffs matter. Retraining Rapid reduced labeled trail error and mixed error, while the frozen Rapid fit retained the best fast scores on both video sources. In the matched Plain and Both comparison, adding both directional penalties improved entry and exit scores slightly at the cost of more stable-region variation. Giving exits still more weight in Trail produced the smallest trail error but more missing opacity on entry. Swift had the lowest mixed labeled error and the best entry score. Its webcam fast error rose by 2.71 points compared with frozen Motion.

The tiny and narrow fits use fewer parameters. Neither recovered the original Motion fit's fast score on either video source. All new fits increased webcam error for partial-opacity labels relative to frozen Motion. These labels include motion blur, hair and difficult boundaries. That motivates testing stronger supervision for partial pixels and giving the correction itself information about the previous frame.

### How much can a local correction repair?

The [bounds](staged18-limits.py) estimate the smallest possible mean absolute error under the existing correction limits. An ideal predictor knows the answer and picks the best reachable value independently for every output pixel. This is optimistic because actual neighboring pixels share texels and network weights. Open keeps the Both limits with a lower threshold. Loose also increases the range allowance and uses all four rings. Neither is a trained result.

The off-center sample is the seventh sampling group. Excess covers near-transparent labels (at most 5 of 255) where guidance predicted above 64. Missing covers near-opaque labels (at least 250) where guidance predicted below 191. Fast again uses both directions and counts absolute error. The six labeled validation clips contributed 9,216 uniform locations across frames and 3,931 fast pairs. Repeated measurements on the same tracks are correlated.

| Limit | Rings | Extra | Threshold | Uniform | Fast | Off-center | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Guided | | | | 5.67 | 20.67 | 9.93 | 77.56 | 77.96 |
| Motion | 3 | 0.20 | 0.045 | 4.58 | 8.68 | 4.62 | 50.98 | 54.55 |
| Rapid | 3 | 0.35 | 0.055 | 4.31 | 7.24 | 4.18 | 45.52 | 50.64 |
| Balanced | 3 | 0.10 | 0.065 | 4.81 | 10.04 | 5.08 | 55.48 | 58.05 |
| Both | 3 | 0.16 | 0.060 | 4.68 | 9.20 | 4.79 | 52.76 | 56.01 |
| Tiny | 2 | 0.16 | 0.060 | 4.85 | 9.90 | 4.97 | 54.73 | 57.99 |
| Sparse | 3 | 0.16 | 0.095 | 4.73 | 9.39 | 4.84 | 53.31 | 56.76 |
| Wide | 4 | 0.16 | 0.060 | 4.57 | 8.91 | 4.69 | 51.37 | 54.87 |
| Open | 3 | 0.16 | 0.005 | 4.66 | 9.17 | 4.78 | 52.66 | 55.67 |
| Loose | 4 | 0.62 | 0.005 | 3.18 | 4.50 | 3.09 | 31.00 | 38.54 |

With Motion's limits even an ideal local predictor leaves at least 80.8% of the uniform error and 42.0% of fast error. Expanding the neighborhood and limits in Loose still leaves 56.1% of the uniform error. These bounds point to two separate opportunities. Temporal features may help on moving edges. Repairing a large, confidently wrong region often needs a better coarse prediction.

## Reproduction

From the meet directory, set `HD` to the private data directory used for the [beta 17 setup](STUDY17.md#reproduction). It must contain the original joint cache, high-resolution camera frames, distillation data, frozen fits and manifests for the reserved clips. Place `train-00000-of-00165.parquet` of the linked revision under `round18/staged`. Run the first command in an environment with PyArrow 20, Pillow 12 and FFmpeg. Use the previous CPU PyTorch environment for the rest.

~~~powershell
python -B benchmarks/hd/staged18-source.py $env:HD
python -B benchmarks/hd/staged18-check.py $env:HD --before-fit
python -B benchmarks/hd/staged18-data.py $env:HD
python -B benchmarks/hd/staged18.py $env:HD
python -B benchmarks/hd/staged18-check.py $env:HD
python -B benchmarks/hd/staged18-limits.py $env:HD
~~~

The [checks](staged18-check.py) cover corner clamping, final reconstruction, gradients, history, scene cuts, saved validation metrics, an independent NumPy forward pass and shader source generation. Use the browser measurements to assess full-image quality, speed and temporal behavior.
