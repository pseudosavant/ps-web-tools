# Packed inference on the 5500U

These [kernel experiments](kernel18.mjs) keep the beta 17 weights, channel counts, integer scales, history and compositor fixed. They modify only the packed Small graph in memory. They can also run with the experimental HD parameters. The [earlier study](buffers17.md) fused four resizes. This round targets access patterns and the lifetime of the remaining activations.

## Decoder reads

Two blocks each contain a pair of 3 × 3 convolutions. The first convolution in each block combines separately quantized low and high inputs. The second reads its predecessor's packed output, including the existing zero border. Each invocation computes two horizontally adjacent output pixels for four channels.

- `plan18` stores packed 4-channel words in separate image planes. Neighboring invocations now fetch words two positions apart within a plane. They previously advanced by twice the number of channel groups. Writing these planes during packing can cost more than writing interleaved channels. The second convolution still returns interleaved FP16 data.
- `slide18` loads the four distinct pixels underlying two overlapping three-pixel windows once per row. This reduces source word reads per channel group from 18 to 12 per output pair. It keeps the number of dot products fixed. Integer accumulation order changes. Each branch has at most 9 × 128 signed products bounded in magnitude by 128 × 127, so the sum fits in a signed 32-bit integer.
- `plan18+slide18` tests the same four reads on the new layout. `pair18` groups the four words into two adjacent two-word loads. The padded width, plane size and starting column are even at every supported shape. Reading the last pair of outputs uses the right border of the same row. The store still uses scalar words because the left halo offsets the interior by one.

## Encoder and feature tiles

- `cols18` uses separate planes for the ten packed expansions, eleven packed depthwise results and eleven inputs with dynamic scales. Consecutive pointwise invocations read consecutive pixels of one four-channel group. Residual connections and decoder skips keep their original interleaved FP16 values.
- `join18` fuses dynamic input packing into the preceding projection, including any residual addition. All rows in a workgroup process the same strip of pixels. Each row contributes a maximum across eight channels. After one barrier every row can compute the scale for its pixel. One row writes the scale. Every row writes its signed activation bytes. The original FP16 output stays available for the other consumers. All workgroups cover complete strips and all invocations reach the barrier.
- `pad18` gives each bounded expansion a two-pixel zero border. Its consumer can read all 9 or 25 taps without a separate test for every sample. Zero represents zero at this unsigned stage. The later sign-bit change remains inside the depthwise filter. The [tests](kernel18.test.mjs) check the stride-two asymmetry and edge addresses.
- `bank18` organizes the 18 × 18 workgroup tile for the 32-channel feature head as eight planes. Each plane has 324 words. The convolution reads adjacent words for neighboring pixels in the same row. Cooperative loads now write to separated locations. Timing must cover both parts.

`join18` reduces the number of graph dispatches from 55 to 44. The original per-pixel packing reads the FP16 tensor once for the peak and again for the conversion. The 11 tensors total 588 KiB at 448 × 256 and 1,260 KiB at 640 × 384 per scan. Register pressure, workgroup synchronization and the new layout can offset those savings. Dispatched work and explicit shader reads do not measure physical bandwidth.

## Reuse across stages

`reuse18` allocates four graph-local scratch buffers. A given stage finishes reading each buffer before the next writer for that role runs. The expansion, depthwise result, dynamically packed activation and scale always use different buffers. The FP16 residual tensors remain separate. When combined with `pad18`, the expansion uses a pool keyed by the exact width, height and channel count. Reusing a buffer with different dimensions could expose stale interior values in the halo.

The table counts only these four roles. Each cell is allocated storage in KiB. It excludes the weights, FP16 inputs, skip tensors, decoder, workgroup storage and GPU allocation overhead. The combined case requires eight buffers because it has five distinct halo shapes. The original uses 43 buffers across these four roles.

| Mask size | Beta 17 | Reuse | Saved by reuse | Padding | Padding and reuse |
| --- | ---: | ---: | ---: | ---: | ---: |
| 384 × 224 | 2,381.531 | 798 | 1,583.531 | 2,858.906 | 1,406.625 |
| 448 × 256 | 3,175.375 | 1,064 | 2,111.375 | 3,719.125 | 1,828.250 |
| 512 × 288 | 4,082.625 | 1,368 | 2,714.625 | 4,692.750 | 2,305.125 |
| 640 × 384 | 6,804.375 | 2,280 | 4,524.375 | 7,569.375 | 3,712.500 |

To reproduce the unpadded totals, count one byte per channel at each spatial position for each of the three packed arrays, plus four bytes per pixel in the dynamic scale array. Use the [Small encoder](encoder16.py) shapes. Without a pool, sum all layers. With reuse, take each role's maximum. In 32-bit words these maxima are 3/2, 9/16, 1/4 and 1/16 times the input mask area. For the halo variant, add four to both spatial dimensions of each expansion before multiplying by its channel count. With reuse, count each distinct padded shape once. These figures describe buffer capacity. Savings in device memory traffic require separate testing.

## First comparison

The 5500U ran 16 timing rounds at each size. Each trial used ten graph executions per batch. Across the first eight validation portraits, every tested candidate reproduced every opacity value read back from `int` at both sizes. That control is the beta 17 packed graph.

Savings below are the median of the 16 within-round percentage changes. A positive value means the experiment took less time. The counts show how often it was faster than the control in the same round. At 448 × 256 the control's median was 4.135 ms per frame and its 90th percentile was 4.69 ms. At 640 × 384 the same values were 8.94 and 9.44 ms. Times drifted during the HD run. Calculating percentages on the individual pairs keeps each comparison within one sweep of the candidates.

| Candidate | Small 448 saved | Faster rounds | HD 640 saved | Faster rounds |
| --- | ---: | ---: | ---: | ---: |
| `plan18` | 15.2% | 16 | 17.6% | 16 |
| `slide18` | 7.7% | 15 | 4.4% | 14 |
| `plan18+slide18` | 13.7% | 16 | 17.3% | 16 |
| `pair18` | 18.2% | 15 | 19.2% | 16 |
| `cols18` | 4.4% | 13 | 9.8% | 15 |
| `join18` | 2.6% | 12 | −3.2% | 6 |
| `cols18+join18` | 7.8% | 14 | 6.9% | 16 |
| `bank18` | 2.4% | 9 | 0.3% | 9 |
| `pad18` | 4.6% | 10 | −0.1% | 7 |
| `reuse18` | 3.9% | 11 | 0.0% | 7 |

The largest consistent change was moving decoder activations into planes. Sharing the overlapping taps on its own saved less. Combining the two with aligned pair reads gave the strongest result. At 448, `pair18` measured 3.355 ms at the median and 3.89 ms at the 90th percentile. At 640 it measured 6.925 and 7.71 ms. The activation pool reduced allocation size. Its effect on graph time was less clear.

## Additional candidates after the first timing runs

Each case below starts with `pair18+cols18`. This fixes the layouts of the decoder input and the transient encoder arrays before testing more changes. Arithmetic and memory counts describe the generated shader code. Caching and compiler transformations can make the actual measurements quite different.

| Flag | Change | Tradeoff |
| --- | --- | --- |
| `quart18` | Compute four adjacent decoder pixels using six input words per row | Uses 18 words per four outputs instead of 24. Falls back to pairs if the row width is only divisible by two |
| `box18` | Compute a 2 × 2 decoder patch with the complete 4 × 4 neighborhood in registers | Uses 16 words per four outputs. More values remain live in each thread |
| `order18` | Rearrange quantized decoder weights once so the innermost tap reads are adjacent | The permutation adds setup work. It can combine with either larger patch |
| `duo18` | Read two adjacent activation words and update two pointwise output groups per invocation | Shares weights between two pixels while doubling the number of accumulators |
| `line18` | Read four adjacent words and update one pointwise output group | Shares weights between four pixels. Each input word now serves one group |
| `planes18` | Keep the FP16 projections, residual connections, decoder skips and decoder outputs in channel planes | Brings neighboring pixels together in the remaining readers. The last upsampling convolution restores the interleaved layout |
| `swizzle18` | Assemble four channel words by interleaving alternate bytes, then combining halfwords | The bit operations replace four separate pack instructions for each four-tap set. Compiler support for those instructions affects the outcome |
| `rgbTile18` | Share a tile of camera colors with the final 3 × 3 convolution and zero its border | Adds 2,592 bytes of workgroup memory. At 640 × 384 the number of explicit color loads falls from 2,205,700 to 308,740 |
| `tilePair18` | Load a pair of four-channel vectors in the penultimate layer and consume pairs of packed words from the shared tile | Halves the number of explicit loads and doubles the bytes per load. The number of stored values stays the same |

The vectorized pointwise variants divide the lane count by two until it divides the number of pixels. This permits the smaller experimental HD grids with an odd number of pixels at the bottleneck. Use only one of `duo18` and `line18`. Neither can be combined with `join18`. The `planes18` transform also needs the separate packing pass. Use only one of `box18` and `quart18`.

### What changed when the planes extended through FP16

The next comparison kept the same eight portraits and ten runs per batch. It used 14 timing rounds. For this table, percentages measure the incremental saving against `pair18+cols18`. Negative percentages indicate slower processing. All nine alternatives matched all readback values from the beta 17 control at both sizes.

| Added flag | Small 448 saved | Faster rounds | HD 640 saved | Faster rounds |
| --- | ---: | ---: | ---: | ---: |
| `quart18` | −11.2% | 0 | −8.8% | 0 |
| `box18` | −15.1% | 0 | −11.4% | 0 |
| `order18` | 2.0% | 9 | 0.6% | 9 |
| `duo18` | −3.6% | 4 | −3.2% | 3 |
| `line18` | −8.1% | 2 | −8.1% | 2 |
| `planes18` | 8.9% | 12 | 4.8% | 10 |
| `swizzle18` | 1.8% | 10 | −1.0% | 6 |
| `rgbTile18` | 3.4% | 12 | −2.6% | 6 |
| `tilePair18` | −1.2% | 7 | −5.0% | 4 |

The two larger decoder patch sizes reduced shader reads and lost every timing round. Allocating more work to each invocation can increase register use and reduce parallelism. The timing results alone cannot establish which effect dominated.

`pair18+cols18+planes18` took 2.975 ms at 448 and 5.825 ms at 640. The paired median savings against `int` were 27.1% and 31.9% respectively. The combination beat `int` in all 14 rounds at both sizes. The simpler `plan18+cols18+planes18` option retains the original scalar reads and loop order. It targets the same memory layout.

## Diagnosing dispatch costs

Set `KERNEL18_PROFILE` to `1` to add the [timestamp diagnostic](kernel18.mjs) after the ordinary accuracy and timing runs. The device must support WebGPU timestamp queries. Each dispatch gets a separate timed pass, including the dynamic packing pass and the decoder packing pass. The diagnostic warms up one batch and alternates the order of the candidates. It always uses eight frames per batch and uses the configured number of rounds. Each batch reads back only timestamps.

The `profile18` rows report mean, median and 90th percentile milliseconds per frame for each stage. The `layers` list preserves dispatch order and reports the mean for each operation. The `total` field sums intervals between the timestamp pairs. Splitting the graph changes scheduling, and the sum excludes gaps between passes. Short operations can be close to the timer's resolution. Use these results to prioritize experiments. Leave the diagnostic off for final comparisons.

On HD 640, 64 measured frames gave the following mean device times in milliseconds. This diagnostic preceded the second set of graph comparisons. Both configurations used 55 passes. The largest changes were in the first convolution of each decoder block and in the encoder expansions.

| Stage | Beta 17 | `pair18+cols18` |
| --- | ---: | ---: |
| Input adapter | 0.268 | 0.269 |
| Stem projection | 0.393 | 0.395 |
| Stem depthwise | 0.409 | 0.413 |
| Pointwise projections | 0.793 | 0.722 |
| Dynamic packing | 0.141 | 0.135 |
| Expansions | 1.436 | 0.636 |
| Packed 3 × 3 depthwise | 0.222 | 0.205 |
| Packed 5 × 5 depthwise | 0.280 | 0.276 |
| Decoder packing and interpolation | 0.117 | 0.134 |
| First decoder convolutions | 2.342 | 0.901 |
| Second decoder convolutions | 0.512 | 0.378 |
| Final upsampling convolution | 0.614 | 0.603 |
| Feature head | 0.351 | 0.349 |
| RGB head | 0.435 | 0.423 |
| Sum of timed intervals | 8.313 | 5.840 |

The 0.808 ms for the two stem operations prompted a separate experiment. `stemFold18` computes two groups of four FP16 channels on an 18 × 18 workgroup tile. Its central 16 × 16 region feeds the stem depthwise filter. Neighboring groups recompute the one-pixel border. This removes one dispatch and a 960 KiB intermediate at 640 × 384 or 448 KiB at 448 × 256. The workgroup uses 5,184 bytes for the tile. The fused pass is reported under the stem depthwise stage.

## Reproduction

Use the [kernel benchmark setup](kernels16.md#method-and-reproduction) with Node 25 and the private fixtures. From the meet directory, a screening run can use the following settings.

~~~powershell
node --test benchmarks/hd/kernel18.test.mjs
$env:WIDTH = '448'
$env:HEIGHT = '256'
$env:HD16 = '0'
$env:SPLIT = 'distill/validation'
$env:COUNT = '8'
$env:BATCH = '10'
$env:ROUNDS = '16'
$env:MODES = 'int,plan18,slide18,plan18+slide18,pair18,cols18,join18,cols18+join18,bank18,pad18,reuse18'
node benchmarks/hd/kernel18.mjs --graph
~~~

For HD use 640 × 384 and set `HD16` to `1`. Alternate the order of the candidate list in a repeat run while keeping `int` first. The [graph runner](kernels16-run.mjs) warms up and reverses its timing order on alternate rounds. It repeats the last input for timing and reads back all selected examples for accuracy. Its `bytes` field sums the bound expansion buffer capacity at each use, which can count reused buffers several times. Use the allocation method above to compare memory.

`stock` is the original floating-point network. `int` is the [unchanged beta 17 integer implementation](https://github.com/pseudosavant/ps-web-tools/blob/d2fe3e1/meet/longpipe-integer.js). If the current file has changed, the runner reads that revision from Git. `intDelta` is mean absolute deviation in opacity percentage points from this packed control. `intMax` is the largest deviation on the zero-to-one opacity scale. A zero maximum establishes agreement on the tested images and device. Independent labels, temporal replays, full worker timings and receiver playback remain separate checks.

For the follow-up table, use the same two model sizes, batch size and validation subset. Set these variables before each run.

~~~powershell
$env:ROUNDS = '14'
$base = 'pair18+cols18'
$added = 'quart18','box18','order18','duo18','line18','planes18','swizzle18','rgbTile18','tilePair18'
$env:MODES = (@('int',$base) + @($added | ForEach-Object { "$base+$_" })) -join ','
node benchmarks/hd/kernel18.mjs --graph
~~~

For the dispatch table, use 640 × 384 with `HD16` enabled and these settings.

~~~powershell
$env:KERNEL18_PROFILE = '1'
$env:COUNT = '2'
$env:ROUNDS = '8'
$env:BATCH = '8'
$env:MODES = 'int,pair18+cols18'
node benchmarks/hd/kernel18.mjs --graph
$env:KERNEL18_PROFILE = '0'
~~~
