# Smaller HD decoders and quantization-aware training

The goal was to keep the same trained HD output at a lower cost per frame. The [trainer](compact.py) reuses the frozen Longpipe Small encoder. It shrinks entire feature channels so that ordinary browser shaders can process narrower tensors. A second experiment asks how many bits each weight needs for distribution.

## Method

We reused [the 640 training split and feature caches](NEXT.md). All selection used 160 training portraits and 20 held-out validation portraits. No motion test clips entered this experiment. The synthetic gestures and real-video history correction are separate from this decoder. The training targets here are human opacity masks, cached XL predictions and the beta 13 HD decoder.

For each of the five layers from the bottleneck through the second decoder block, we collected an activation Gram matrix. We estimated how much the next layer would change if one channel disappeared, accounting for its correlation with the remaining channels. At each removal we chose the smallest predicted error and refit the remaining filters by regularized least squares. Encoder skips retain their full width. The final projection retains 32 output channels and the existing full-resolution head.

The first two students had 240 Adam updates each with batches of two, gradient clipping and a cosine learning rate schedule. They learned from opacity and cross entropy errors plus intermediate feature differences. The target relies less on either teacher when it disagrees with the annotation. The loss increases when the HD teacher misses a foreground pixel. The checkpoint score adds outline error, twice the whole-image error, excess background and missing foreground. We checked the first update, every 40th update and the final update.

For the wider control, we tried 11 reductions plus the original shape. On 17 training portraits we measured disagreement with HD, emphasizing uncertain pixels. We retained the closest architecture using at least 15% fewer decoder multiply-accumulates. It received 120 lower-rate updates. The original HD control kept its trained weights.

| Shape | Bottleneck | First pair | Second pair | MACs, M | Weighted disagreement |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original | 128 | 64/64 | 32/32 | 326.6 | 0.00000 |
| Neck | 80 | 56/56 | 32/32 | 273.3 | 0.00427 |
| Early | 80 | 48/48 | 32/32 | 249.0 | 0.00544 |
| Trim | 112 | 56/56 | 28/28 | 268.4 | 0.00619 |
| Wide | 128 | 48/48 | 24/32 | 261.4 | 0.00698 |
| Mix | 112 | 48/56 | 24/32 | 244.3 | 0.00766 |
| Even | 96 | 48/48 | 28/28 | 235.9 | 0.00781 |
| Skip | 112 | 64/48 | 32/24 | 278.0 | 0.00816 |
| Late | 128 | 64/64 | 24/24 | 282.9 | 0.00855 |
| Lean | 96 | 48/48 | 24/24 | 216.8 | 0.01135 |
| Tiny | 64 | 32/32 | 16/16 | 133.4 | 0.02218 |
| Micro | 48 | 24/24 | 12/12 | 101.7 | 0.03871 |

Weighted disagreement is absolute opacity difference from HD multiplied by one plus ten times the HD opacity times its complement. It uses teacher predictions as the sole reference. The top two reductions kept all 32 channels in the second pair of convolutions. This pair operates closest to full image resolution.

## Precision

Post-training quantization (PTQ) groups 32 adjacent weights in GPU packing order. Each group has its own half-precision absolute maximum. Codes span ±127, ±31 or ±7. We kept the biases and final image head in half precision. Quantization-aware training (QAT) simulates packing and unpacking in every training forward pass. The backward pass uses a straight-through gradient. We evaluated the rounded checkpoint, including its half-precision storage.

These trials target download size. Once the worker expands the codes, the WebGL renderer still computes with floating-point textures. **Narrower tensors** reduce inference work. This is separate from the WebGPU path that executes integer dot products.

The two smaller students each received 100 additional updates at each precision. The full and wider controls used 40 updates at 8 and 6 bits. Each control had another branch with the same minibatch order, optimizer, learning rates, schedule and update count, trained in floating point and then quantized. Checkpoint selection can choose different steps. Small changes in scores can arise from fine tuning alone.

## Validation

All scores are mean absolute opacity errors in percentage points. Lower is better. The outline is a six-pixel band on either side of the reference boundary at 640 × 384. Excess counts retained background outside the band and missing counts removed foreground. These numbers are calculated by the training code before browser temporal correction or edge refinement. They are not estimates of call quality.

[All checkpoints and packing measurements](compact-results.csv) show the number of decoder parameters, multiply-accumulates for one 640 × 384 mask, validation scores and packed byte counts. MACs cover the bottleneck through the output head. They omit the encoder, interpolation, activations, correction and compositor. The reported size includes the RTM1 envelope and FP16 head. The current uncompressed HD file uses raw FP16 without this envelope.

| Shape | Bottleneck, first pair, second pair | Parameters | Decoder MACs | Pruned outline | Refitted outline |
| --- | --- | ---: | ---: | ---: | ---: |
| HD | 128, 64/64, 32/32 | 184,528 | 326.6M | 7.944 | 7.944 |
| Neck | 80, 56/56, 32/32 | 131,856 | 273.3M | 8.505 | 8.647 |
| Lean | 96, 48/48, 24/24 | 112,640 | 216.8M | 10.366 | 8.939 |
| Tiny | 64, 32/32, 16/16 | 58,032 | 133.4M | 16.791 | 11.525 |
| Micro | 48, 24/24, 12/12 | 37,208 | 101.7M | 26.780 | No refit |

Lean cut decoder work by 34%. Tiny cut it by 59% but missed more edges. Reducing the number of weights alone is unlikely to preserve the benefits of HD.

| Shape | Weight bits | Packed bytes | PTQ outline | QAT outline |
| --- | ---: | ---: | ---: | ---: |
| Lean | 8 | 121,018 | 8.915 | 9.004 |
| Lean | 6 | 93,082 | 9.147 | 9.345 |
| Lean | 4 | 65,146 | 12.330 | 10.342 |
| Tiny | 8 | 62,920 | 11.513 | 11.618 |
| Tiny | 6 | 48,616 | 12.194 | 11.687 |
| Tiny | 4 | 34,312 | 16.120 | 12.413 |

Four-bit weights benefited the most from QAT. Both models still had higher outline error than their eight-bit versions. For Lean at eight bits, QAT increased outline error slightly but reduced whole-image error from 0.986% to 0.956% and missing foreground from 0.415% to 0.299%. Both the eight-bit and six-bit Lean models selected the first QAT checkpoint. This is weak evidence for sustained improvements from QAT at those precisions.

## Matched controls

| Shape | Bits | Direct PTQ | Extra floating-point training then PTQ | QAT |
| --- | ---: | ---: | ---: | ---: |
| HD | 8 | 7.932 | 8.051 | 8.063 |
| HD | 6 | 8.376 | 8.536 | 8.121 |
| Neck | 8 | 8.654 | 8.732 | 8.736 |
| Neck | 6 | 9.031 | 9.149 | 8.705 |

At eight bits, retaining the original HD layers and quantizing their weights directly gave the best portrait outline score in this series. The overlay uses 197,476 bytes, about 46% smaller than the original 369,110-byte file. Using six bits reduces the overlay to 151,588 bytes but costs some accuracy. At six bits, training through quantization helped recover outline quality compared with direct PTQ. The matched control is important because changes in the optimizer can also shift the output.

## Reproduce

From the meet directory, set `DEEP` and `DISTILL_ROOT` to the original private feature caches. The `deep.json` weights must match the [HD checkpoint](students/deep.xor.gz). Use CPU PyTorch, NumPy and Pillow, plus Node with Float16Array support. Keep the output folder outside the site.

```powershell
$out = 'C:/local/compact'
New-Item -ItemType Directory -Path $out -Force
python -B benchmarks/hd/compact.py --output $out --init *> "$out/init.log"
python -B benchmarks/hd/compact.py --output $out --steps 240 --qat-steps 100 *> "$out/train.log"
python -B benchmarks/hd/compact.py --output $out --models full --steps 120 --sweep --bits 8 6 --qat-steps 40 --control *> "$out/wide.log"
python -B benchmarks/hd/compact-summary.py $out
node --test benchmarks/hd/compact-pack.test.mjs benchmarks/hd/quant.test.mjs
```

The [summarizer](compact-summary.py) uses the [packer](compact-pack.mjs) to verify every selected checkpoint through the real browser application's unpacker. It rejects changes in the numeric value of any reconstructed parameter. The unpack times use Node on the training machine and report the median of 30 invocations following one warmup. Run the same summary again on an idle machine for stable timing comparisons.
