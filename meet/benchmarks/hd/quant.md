# Packing segmentation weights and testing integer inference

Room to Meet · December 21, 2026

**XL can use a much smaller download.** The packed XL file is 8,026,296 bytes. The original file was 15,236,450 bytes. This saves 47.3% before any HTTP compression. On this Windows laptop, the camera worker's unpack function took a median of 75.88 ms in Node 25.3.0. It runs once on model load. GPU inference still uses the original half-precision format.

**The same packing strategy harmed the smaller model.** On the four [motion test clips](NEXT.md#real-human-motion), quantizing all eligible layers at eight bits raised the 640 student's outline error from 6.93% to 10.56%. Despite the error, the relative RMS change in the weights was just 0.45%. The distribution of weights alone is a poor criterion for picking a format.

## Storage and reconstruction

The [encoder](quant.js) keeps the Longpipe segmentation network and omits the unused face and optical flow networks. The FP16 rows show the savings with this change alone. The other rows also pack groups of 32 adjacent coefficients in the vendor's native order. Each group shares one 16-bit peak magnitude. The signed codes use symmetric integer levels centered on zero. A bit reservoir stores whole blocks without padding. The effective cost for a quantized weight is 8.5, 6.5 or 4.5 bits including the peak. Biases, very small layers and layers with partial groups stay in FP16.

| Network | Mode | File bytes | Gzip bytes | Unpack ms | Motion outline error |
| --- | --- | ---: | ---: | ---: | ---: |
| 640 student | FP16 | 1,757,784 | 1,638,324 | 1.31 | 6.93% |
| 640 student | 8-bit | 955,278 | 903,139 | 7.32 | 10.56% |
| 640 student | 6-bit | 741,286 | 725,027 | 17.95 | 21.05% |
| 640 student | 4-bit | 527,294 | 471,553 | 20.22 | 48.24% |
| 640 student | Protected 8-bit | 1,008,836 | 955,589 | 8.36 | 7.05% |
| 640 student | Mixed 6-bit and 8-bit | 838,724 | 813,615 | 14.94 | 7.23% |
| XL 1024 | FP16 | 14,525,506 | 13,467,199 | 12.46 | 5.95% |
| XL 1024 | 8-bit | 8,026,296 | 7,577,858 | 75.88 | 5.55% |
| XL 1024 | 6-bit | 6,293,192 | 6,113,232 | 121.74 | 8.00% |
| XL 1024 | Protected 8-bit | 8,084,810 | 7,638,399 | 64.79 | 5.74% |
| XL 1024 | Mixed 6-bit and 8-bit | 6,413,162 | 6,221,771 | 105.35 | 5.74% |

The FP16 scores are from the unquantized models. Their segmentation tensors match the lossless repack exactly. The measured change on XL could depend on the subjects and backgrounds. Four clips cannot establish a general quality advantage. The 640 sizes cover the **whole** student model. The live 640 option reuses the existing Small base and loads only the extra decoder parameters. Those two distribution schemes have different cache behavior.

The [measurement file](quant.csv) contains 21 cases. `small` means stock Small and `deep` means the 640 student. `originalBytes` is the base vendor download size. `gzipBytes` uses local gzip level 6, independent of server settings. `packMs` is a single offline conversion. `unpackMs` is the median of 11 runs following a correctness check and two warmups. The timing includes allocation but excludes file I/O and GPU upload. CPU scheduling and memory pressure can change it. `relativeRMS` is the Euclidean norm of the coefficient error divided by that of the original active weights. `maxDelta` is the largest absolute coefficient difference.

The `tight` variant keeps the input stem, depthwise convolutions and wrapper at full precision. `mixed` adds 6-bit encoding for eligible layers with at least 32,000 weights. Three sensitivity tests keep the rest of the network in FP16. They quantize only the decoder block convolutions (`safe`), large pointwise expansions (`body`) or large pointwise projections (`proj`). The `selective` variant combines those three tests.

## Can integer arithmetic help at call time?

The [WebGPU microbenchmark](quant-gpu.mjs) compares floating point with the [WGSL packed integer dot product](https://www.w3.org/TR/WGSL/#dot4I8Packed-builtin) on actual Longpipe pointwise convolution shapes. Each output channel has its own FP32 scale for 8-bit coefficients. This layout differs from the packed download. The GPU also quantizes activations. Running the microbenchmark cannot accelerate the live WebGL path.

Each invocation computes eight output channels for a pixel. Both paths write floating-point outputs and include bias and the layer's activation. The integer kernel accumulates signed 8-bit products into 32-bit integers. The implementation dequantizes those sums inside the same dispatch. `fpMs` is the floating-point kernel. `dotMs` assumes already packed activations. `packedAndDotMs` includes an extra GPU dispatch to convert the input. This last comparison is the more useful one. A fixed activation range is calibrated on the benchmark input. Dynamic range estimation at runtime would add cost.

The runner uses a cached 640 × 384 validation example for Small when available. XL uses deterministic synthetic activations with real XL weights and 1024 × 640 model dimensions. It checks sampled values against separate CPU references before timing. `fpError` and `intError` are relative RMS discrepancies from the respective floating-point and quantized references. `relative` compares the two references. It measures layer output differences, independent of the final mask.

Each timing is the median of nine batches with rotating order after warmup. Each batch has 16 repetitions and waits for GPU completion. Measurements include command submission. They exclude compilation, calibration, transfers and WebRTC. Reusing a single layer favors warm caches. A full graph would also have to keep dispatches efficient and control error accumulation across layers.

The following measurements used Edge 159.0.4402.55 and AMD Radeon integrated graphics 164C. Speedup compares FP16 against the entire integer path, including activation packing.

| Layer | Pixels | Channels | FP16 ms | Packed input ms | Packing plus dot ms | Speedup |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| Small stage 2 expansion | 3,840 | 24 to 144 | 0.4250 | 0.2625 | 0.2750 | 1.55× |
| Small stage 3 expansion | 960 | 40 to 240 | 0.4688 | 0.2063 | 0.2000 | 2.34× |
| Small bottleneck | 240 | 112 to 128 | 0.6500 | 0.2625 | 0.2813 | 2.31× |
| XL stage 4 expansion | 160 | 136 to 816 | 0.5062 | 0.2250 | 0.2125 | 2.38× |
| XL stage 5 expansion | 40 | 232 to 1,392 | 0.6125 | 0.2625 | 0.2875 | 2.13× |
| XL stage 5 projection | 40 | 1,392 to 232 | 0.5563 | 0.2500 | 0.2750 | 2.02× |

The two integer columns use independent batches. Scheduling noise can exceed the small packing cost. Across these six cases the GPU results were within 0.23% relative RMS of their respective CPU references. The references differed by 0.11% to 1.05% relative RMS. These ratios describe individual layers. They cannot predict a full-model frame rate. The next useful experiment is to replace selected pointwise layers in the full WebGPU network and measure moving masks after each change.

## Reproduction

Run from the meet folder with Node 25, the [HD lab environment](README.md#reproduce) and the [decoder cache](NEXT.md#reproduction) in `DEEP`. Provide `XL_WEIGHTS` for the full comparisons. Leave `QUANT_OUT` unset to avoid writing model files. Its optional value should be a private scratch directory. Use `QUANT_CASES` to narrow the list of packing variants. The [weights license](../../vendor/background-effects/longpipe/WEIGHTS_LICENSE) applies to the derived parameter files.

```powershell
node --test benchmarks/hd/quant.test.mjs
node benchmarks/hd/quant.mjs
node benchmarks/hd/quant-gpu.mjs
```

The segmentation and video suites take case suffixes such as `packDeep_tight` and `pack1024_q8`. The lab emulates packing in the browser. Exclude this offline packing step when estimating app startup.
