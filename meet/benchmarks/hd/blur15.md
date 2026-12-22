# Isolating blur at 1080p

The [WebGL study](blur15-run.mjs) measures the work after segmentation. It includes foreground exclusion, separable blur, edge guidance, detail refinement, linear-light blending and the final sRGB output. It excludes the cost of uploading a video frame, predicting the mask, moving a bitmap to another canvas, encoding and WebRTC. A faster composite alone cannot establish a higher call frame rate.

## What helped

Most pixels lie away from the person's boundary. The `exact` variant first samples the filtered mask. If opacity is exactly zero or one, it skips the four color-guided reads and the detail network. All fractional values keep the current guidance and correction. The `solid` variant avoids blending and unnecessary color conversion when the refined opacity reaches either endpoint. It still samples the foreground-excluded blur. These two changes preserve the blur radius, background weighting, kernel and linear-light color transfer.

The [raw measurements](blur15.csv) include a screening round and a confirmation on different frames. The confirmation used the original 640 × 384 HD network to obtain a new mask before each pair of rounds. It used the same mask and image for every compositor in that pair. Each measurement is one synchronized batch of 24 renders. The table gives the median of ten batches per setting in milliseconds per frame. The machine used Edge 159.0.4402.55 on integrated AMD Radeon graphics, device 164C, via ANGLE and D3D11.

| Blur strength | Beta 14 | Exact + solid | Time saved |
| --- | ---: | ---: | ---: |
| Very low | 3.219 | 2.248 | 30.2% |
| Low | 2.690 | 2.179 | 19.0% |
| Medium | 3.190 | 2.485 | 22.1% |
| High | 3.365 | 2.769 | 17.7% |
| Very high | 3.265 | 2.752 | 15.7% |

Exact + solid finished faster in all 50 confirmation pairs and in 20 of 24 initial network pairs. Across both comparisons, the maximum observed difference from beta 14 was zero in 8-bit RGB. This result covers only these fixtures, output sizes and driver. Interpolation precision and rounding near saturated opacity can differ by device. Check hair and edge transitions on other GPUs.

## Alternatives

The screening series below used eight batches of 24 renders per cell with the same network. Each image had a second trial with reversed candidate order. Absolute times shifted between series. Compare each option to the baseline in its own series. The final column is the largest channel change in 8-bit RGB over the synthetic chart and four images at all three strengths.

| Variant | Low | Medium | Very high | Max change |
| --- | ---: | ---: | ---: | ---: |
| Beta 14 | 2.669 | 1.773 | 2.550 | 0 |
| Exact | 1.521 | 1.546 | 2.323 | 0 |
| Skip values within 0.00025 of an endpoint | 1.390 | 1.627 | 1.969 | 1 |
| Vectorize the four guided samples | 1.717 | 1.735 | 2.169 | 1 |
| Vectorize + exact | 1.479 | 1.538 | 1.777 | 1 |
| Polynomial color transfer | 1.781 | 1.790 | 2.015 | 1 |
| Vectorize + exact + polynomial | 1.558 | 1.548 | 1.823 | 1 |
| Solid | 1.719 | 1.762 | 2.004 | 0 |
| Unroll up to 12 paired Gaussian taps | 2.067 | 2.019 | 2.002 | 0 |
| Half-size pyramid for large kernels | 1.990 | 1.831 | 1.619 | 32 |
| Exact + solid | 1.596 | 1.577 | 1.683 | 0 |

A second downsample after isolating background reduced the cost of strong blur. It also changed the apparent edge profile. Vectorized guidance and approximate transfer functions gave inconsistent gains over the two simple shortcuts. The recommended pair uses the original functions everywhere a pixel needs blending.

## Method and reproduction

The [variant generator](blur15.mjs) changes the pinned beta 14 shaders in memory. The browser receives only local, intercepted requests. The four source images per series are 720p frames from the first movement fixtures scaled to 1920 × 1080. The mask input uses canvas scaling. The network stage uses the Small encoder and HD decoder with reset history. The synthetic chart has two-pixel stripes, a flat color and a soft undulating edge. Comparing against the same renderer isolates changes in the final image. It does not measure predicted mask accuracy.

A one-pixel readback waits for the GPU before and after each timed batch. The separate quality pass reads the full image. The CSV gives mean absolute error, maximum error, percent of channel differences above two and root mean squared error. Errors are in 8-bit channel values. The 944 rows include 584 timed batches and 360 image comparisons. All timing rows are batch averages. They cannot predict single-frame latency spikes.

In the meet folder, use the [Edge runner environment](README.md#reproduce), a checkout with beta 14 in Git history and `FIXTURES_ROOT` pointing to the original four movement sequences. No camera is used. The initial pilot called `first` used supplied alpha images and timed only the first image. Its four rounds used batches of 20. The following commands reproduce the two main series.

```powershell
$env:MASKS = 'network'
$env:ROUNDS = '8'
$env:BATCH = '24'
$env:LEVELS = 'low,medium,very-high'
$env:IMAGES = 's1-015,s2-015,s3-015,s4-015'
$env:VARIANTS = 'base,exact,skip,quad,quad+exact,poly,quad+exact+poly,solid,static,pyramid,exact+solid'
node benchmarks/hd/blur15-run.mjs

$env:ROUNDS = '10'
$env:LEVELS = 'very-low,low,medium,high,very-high'
$env:IMAGES = 's1-019,s2-019,s3-019,s4-019'
$env:VARIANTS = 'base,quad+exact,exact+solid,quad+exact+solid'
node benchmarks/hd/blur15-run.mjs
```
