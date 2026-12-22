# Removing intermediate buffers from the WebGPU graph

These experiments keep the model weights, layer shapes and training fixed. The reference is the [beta 16 packed Small graph](https://github.com/pseudosavant/ps-web-tools/blob/8b16594/meet/longpipe-integer.js). The device and test method follow the [previous kernel study](kernels16.md). We tested the complete graph and a separate worker with blur at 1080p.

## Moving interpolation into its consumers

Several layers first write a larger image and then use that image once. Instead of materializing four complete intermediate tensors, the new shaders read from the smaller tensors. Each 2× resize still uses the same bilinear coefficients and half-float rounding.

- Both decoder skip connections expand the low-resolution input while converting it to packed signed bytes.
- The 32-channel feature layer builds only the 18 × 18 patch needed for a 16 × 16 output tile. Each group shares 10,368 bytes, including the one-pixel border. Sampling outside the image encodes zero. All invocations reach the workgroup barrier before the output bounds check.
- The two useful channels feeding the final convolution each retain their original 16 bits. Previously the tensor included two extra zeros at each position. Another shared patch performs interpolation immediately before the RGB convolution.

The changes reduce 59 compute dispatches to 55. There are still 37 packed integer layers. They do not require another model or an extra browser capability.

| Intermediate eliminated or narrowed | 448 × 256 saved KiB | 512 × 288 saved KiB | 640 × 384 saved KiB |
| --- | ---: | ---: | ---: |
| Upsampled 128-channel decoder input | 112 | 144 | 240 |
| Upsampled 64-channel decoder input | 224 | 288 | 480 |
| Upsampled 32-channel byte features | 896 | 1,152 | 1,920 |
| Half-size feature padding | 112 | 144 | 240 |
| Full-size feature tensor | 896 | 1,152 | 1,920 |
| **Total** | **2,240** | **2,880** | **4,800** |

These are logical device buffer sizes. Workgroup scratch space, repeated reads of the smaller inputs, alignment and caches affect the physical savings. We did not measure DRAM bandwidth or energy use.

## Graph results

Medians in milliseconds for batches of the complete segmentation graph. The earlier screens overlapped with other CPU jobs. The final three sets compared each implementation in one session per set, alternating order to limit drift.

| Set | Beta 16 | Four resizes fused | Also fuse stem | Time saved by four resizes |
| --- | ---: | ---: | ---: | ---: |
| Small 448, 20 portraits | 4.74 | 4.04 | 4.01 | 14.7% |
| Small 448, 44 labeled motion frames | 5.59 | 4.40 | 4.34 | 21.4% |
| HD 640, 8 webcam frames | 13.04 | 11.46 | 11.58 | 12.1% |

Across these 72 inputs, every opacity value read back from both new graphs equaled the beta 16 value. This agreement is specific to the tested path and driver. It does not establish that the mask is correct. The mean absolute errors on the three input sets were 1.658, 2.980 and 5.065 opacity points respectively. The webcam labels are offline estimates from Robust Video Matting. Measurements here cover raw network output at model resolution. The call and temporal tests measure the rest of the pipeline.

We selected the four fusions without the extra stem kernel. Quantizing the projected features or changing the order of projection and interpolation produced small numerical differences. Rescheduling the stem yielded little consistent speedup and introduced another specialization.

## Worker timings

The [worker measurements](buffers17-worker.csv) include history, transfers and 1080p blur in addition to the segmentation graph. Each value is the median milliseconds per frame over batches of eight. A and B ran in opposite order. The scene remained the same.

| Size and strength | Beta 16 A | Fused A | Beta 16 B | Fused B |
| --- | ---: | ---: | ---: | ---: |
| Small 448 Low | 10.45 | 11.11 | 13.49 | 8.69 |
| Small 448 Very high | 12.18 | 12.40 | 12.01 | 9.31 |
| Small 512 Low | 10.34 | 9.69 | 10.67 | 10.59 |
| Small 512 Very high | 11.66 | 11.91 | 12.13 | 13.64 |

The four fusions improved four of these eight comparisons. The high variation between rounds limits conclusions about the whole pipeline. The 512 Very high result regressed in both rounds. The stem variant was faster than the four fusions alone in both 512 rounds, but it was slower in three of the four 448 comparisons. A single fast graph does not guarantee faster playback.

## Variants and reproduction

[Measurements for all graph trials](buffers17.csv) use the beta 16 [graph runner](kernels16-run.mjs) and [metric definitions](kernels16.md#method-and-reproduction). For accuracy we render every selected input, compare predicted opacity and the labels on the model grid, and compare each prediction against the packed baseline. The floating-point `stock` graph supplies additional reference values. For timing we repeat the last input after a warmup batch. The order reverses on alternate rounds. The CSV lists milliseconds per frame in each batch. For motion clips we take frames 0 and 7 of each clip. These independent frames measure spatial error.

The [variant generator](buffers17.mjs) uses Git history containing beta 16. It supports these cases.

- `int` loads the original beta 16 implementation.
- `pair` stores the last two channels in a pair of half floats. `tile8` and `tile16` add a shared 8 × 8 or 16 × 16 tile at the final convolution. Each includes the pair optimization.
- `direct` interpolates in the two decoder packing kernels.
- `align` groups adjacent threads by feature channels. `fuse8` and `fuse16` instead use a shared patch for the 32-channel byte inputs to the feature layer.
- `squash` uses byte storage for the 32-channel projection. `project` moves its affine part to the coarser grid before interpolation.
- `stem` packs the first 16-channel output at the end of its projection. A single thread holds all 16 values to calculate their per-pixel scale.

Use the [beta 16 fixture preparation](kernels16.md#method-and-reproduction) and set `HD`, `CHROME_PATH` and `PLAYWRIGHT_PATH`. This run used Node 25.3. For each graph series use the listed `w`, `h`, `count`, `batch` and number of populated `ms` columns as `WIDTH`, `HEIGHT`, `COUNT`, `BATCH` and `ROUNDS`. Use the comma-separated names from the series except `stock`, in CSV order. Set `HD16=1` for HD and `0` otherwise. Set `SPLIT` to `.` for labeled motion, `round15/data/hd` for webcam or `distill/validation` for all other trials. The following commands run the labeled comparison and the 1080p worker series from the meet folder.

~~~powershell
$env:MODES = 'int,tile16+direct+fuse16,tile16+direct+fuse16+stem'
$env:SPLIT = '.'
$env:WIDTH = '448'
$env:HEIGHT = '256'
$env:HD16 = '0'
$env:COUNT = '44'
$env:BATCH = '12'
$env:ROUNDS = '10'
node benchmarks/hd/buffers17-run.mjs
node benchmarks/hd/buffers17-run.mjs --worker
~~~
