# Integer inference in the full WebGPU graph

The [layer microbenchmarks](quant.md) compared isolated matrix products. This experiment runs the complete Longpipe Small segmentation graph with selected layers computing 8-bit dot products. The input and output remain floating point. The [kernels](int-network.js) keep the original graph connections, including the residual additions. All intermediate inference data stays on the GPU.

## Formats

- Weight rows have independent symmetric scales. Each 32-bit word holds four signed input coefficients for one output channel. Each thread normally accumulates eight output channels. The [WGSL dot4I8Packed primitive](https://www.w3.org/TR/WGSL/#dot4I8Packed-builtin) accumulates signed products into 32-bit integers. This format is independent of the packed XL download.
- Unbounded inputs to expansion and bottleneck layers use one dynamic scale per pixel. The shader computes the absolute maximum over all channels and reuses that scale across output channels. This keeps an outlier in one pixel from dictating the range of the entire frame.
- The preceding depthwise operation limits projection inputs to the range 0 to 6. We use all 256 codes by subtracting 128 after rounding. The sum of each quantized weight row determines a fixed offset that is added back to the bias when creating the kernel.
- For the fused variants, a depthwise shader emits the packed result directly to its only consumer. This removes an extra pass and halves the storage of that intermediate relative to FP16. Depthwise multiplication itself still uses floating point.
- The [optional head](int-head.js) eliminates the unused base mask, specializes exact 2× bilinear scaling and shares samples across 16 channels for the last upsampling convolution. Its optional spatial passes specialize the 3×3 feature expansion and final opacity prediction. The `precise` switch uses the original order of the bilinear samples. GPU arithmetic can still round slightly differently.

## Calibration and layer selection

[Calibration](int-calibrate.mjs) uses eight portraits from the **training** split. The zero-based row indices are 3, 20, 37, 54, 71, 88, 105 and 122. No test videos enter calibration. For this procedure the inputs are resized to 448 × 256. Readback occurs only in offline calibration and comparison scripts.

The script starts with an all-floating-point graph. It changes one layer at a time and measures the change in final opacity across the image. It also collects average input and reconstructed input values per channel from the unmodified activations. For each output channel, the correction is the original row applied to the original mean minus the quantized row applied to the reconstructed mean. This estimates the mean response bias introduced by quantization. The correction is folded into existing bias storage. It cannot account for interactions among layers or for prediction errors that average to zero.

The largest individual shifts occurred at layers 16, 10, 2, 4, 20 and 6. We left these six layers plus 0 and 21 in floating point for the selective variant. This keeps the first projection and last bottleneck untouched. The other 14 layers cover 83.1 million of the 117.9 million pointwise multiply-accumulates per 448 × 256 frame. Those counts exclude the depthwise, decoder and output layers.

| Mode | Layers using INT8 | Meaning |
| --- | ---: | --- |
| `stock` | 0 | Original WebGPU operator library |
| `float` | 0 | Specialized floating-point pointwise kernels |
| `expand` | 11 | Expansion and bottleneck only |
| `project` | 11 | Projection only |
| `late` | 12 | Minimum input and output width of 80 channels |
| `select` | 14 | Sensitivity-based selection |
| `int` | 22 | All encoder and bottleneck pointwise operations |
| `fusedFloat` | 0 | Specialized depthwise and pointwise float control |
| `fusedSelect` | 14 | Selective plus direct packing by depthwise shaders |
| `fused` | 22 | All pointwise plus direct packing |

On the first validation portrait at 448 × 256, mean absolute deviation from stock was 2.898% with all 22 pointwise layers quantized. Bias calibration reduced it to 1.324%. The selective version moved from 0.903% to 0.304%. The specialized pointwise float control matched exactly. The fused integer variants matched their nonfused equivalents on this image. These numbers measure agreement with the original model. Evaluating accuracy requires independent labels. Individual pixels can change substantially more than the mean. One image cannot establish segmentation quality.

## Reproduce

Use the [portrait preparation](DISTILLATION.md) and [Edge runner setup](README.md#reproduce). From the meet folder, configure `PLAYWRIGHT_PATH`, `CHROME_PATH` and `DISTILL_ROOT`. Keep `INT_OUT` outside the site. The calibration run requires a browser with WebGPU FP16, packed integer dot products and JavaScript Float16Array support.

```powershell
$env:INT_OUT = 'C:/local/time/int-moments.json'
node benchmarks/hd/int-calibrate.mjs
$env:INT_IMAGE = "$env:DISTILL_ROOT/validation/p3m-70-image.jpg"
$env:WIDTH = '448'
$env:HEIGHT = '256'
$env:MODES = 'stock,float,int,int::correct,select,select::correct'
node benchmarks/hd/int-check.mjs
$env:WIDTH = '640'
$env:HEIGHT = '384'
$env:MODES = 'stock,stock:::precise,fused::correct:precise,fusedSelect::correct:precise'
node benchmarks/hd/int-check.mjs
node --test benchmarks/hd/int-network.test.mjs
```

The [comparison runner](int-check.mjs) uses comma-separated cases. Within one case, four colon-separated fields choose mode, groups of four output channels per thread, whether to apply calibration, and the optional output head. The second field accepts 1, 2 or 4. An empty field defaults to two. Set the third field to `correct` to add the bias correction. For the fourth field choose `up`, `all` or `precise`. Empty third and fourth fields leave calibration and the optional head disabled.

Timings rotate case order, discard the first round and synchronize after each batch. Defaults are five recorded rounds of eight inferences. Set `ROUNDS` and `BATCH` to override them. These timings exclude video conversion, camera transfers, compositing and WebRTC delivery. Model construction, the first execution and the validation readback contribute to the separately reported initialization time.
