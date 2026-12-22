# Reducing the cost of background blur at 1080p

The [beta 17 worker](https://github.com/pseudosavant/ps-web-tools/tree/d2fe3e1/meet) isolates background samples in linear light. It blurs their premultiplied colors and the squared background coverage together. A final pass divides by the blurred coverage, restores foreground detail and converts the result back to sRGB.

The [experiment generator](blur18.mjs) edits local modules in memory. It leaves prediction, temporal filtering, model resolution and weights alone. Apply it after the [correction transforms](trial17.mjs). The earlier [compositor study](blur15.md) explains the existing WebGL shortcuts for opaque and transparent regions.

## Avoid work at the endpoints

- `edge18` moves the WebGL background read behind the opaque check. At zero opacity it also avoids fetching full-resolution foreground color. A correction network running in the same pass can still change a saturated input, so that path must fetch foreground color first. When correction is already complete on a separate grid, the early return is available again.
- On WebGPU, `edge18` gathers the four nearby opacity values. If all are zero or all are one, it skips guided upsampling and the detail network. A positive weighted mean of identical values equals that value. This assumes the gather and the guidance code choose the same texels. Check images at fractional positions and borders on each driver.
- WebGPU `sample18` instead checks one filtered mask sample for zero or one. If filtering rounds a small contribution to an endpoint it can disagree with the four-neighbor check. In all three WebGPU tests, the original color guidance remains available for fine edges.
- WebGPU `near18` relaxes that test to within 1/8192 of either endpoint. The detail network already leaves values within 0.02 of either endpoint unchanged. With the same four samples, an ideal linear blend of two colors in [0,1] would change by at most 1/8192 before the sRGB curve. The curve's steepest slope of 12.92 would turn that into about 0.4 levels out of 255. Texture-coordinate precision, device rounding and later conversion still need testing.
- `cover18` checks each sample's background weight before decoding its color. An exactly excluded sample contributes zero to both the numerator and denominator. Other samples in the same downsampling footprint still contribute normally. A branch only saves work when enough neighboring invocations can take the shortcut together.

## Remove four divisions from color guidance

`cofactor18` multiplies all four normalized interpolation weights by the same positive product. Each color denominator cancels against one factor. Two pair products give all four remaining three-factor products. Only the final normalization needs division. For unit RGB the factors are between 1 and 136. Keep this calculation in 32-bit floats since the products can exceed half precision range. The formula is exact in real arithmetic. Rounding near a threshold can still change a pixel.

Use this with blur. It applies to final guidance and, where enabled, the staged correction pass. The original replacement composite stays intact. The separate WebGPU stage extractor uses the first guided function for the lift pass regardless of effect, so avoid this variant for staged replacement controls.

## Fuse two WebGPU passes

`tile18` replaces foreground exclusion and the subsequent horizontal pass with a single compute dispatch. A workgroup builds a shared row of 128 downsampled pixels plus a halo on both sides. Each pixel uses the original four bilinear camera reads and four coverage reads. `quantizeToF16` preserves half-precision storage before interpolating the row in software. The vertical filter still uses the texture sampler.

There are at most 12 paired Gaussian taps per side, each closer than 24 texels. Shared storage is 176 four-component float vectors, or 2,816 bytes per group. Only the required halo is loaded. The whole group reaches the barrier before inactive lanes exit. Positions outside the image clamp to the edge.

At 1920 × 1080 the working image has 480 × 270 pixels. Fusion avoids writing a 1,036,800-byte intermediate image and reading it back in the horizontal pass. It still needs two textures to keep the vertical pass separate. The shared halo duplicates some exclusion work across groups. With Low blur the group needs six extra samples on each side. At Very high blur it needs 24. The manual interpolation can round differently from the texture sampler. Inspect edges at multiples of 128 working pixels and the last partial group.

## Reduce filter reads

The original kernel pairs adjacent positive Gaussian weights, mirrors the result and samples the center separately. For a kernel with n pairs per side, `tap18` splits the center weight between the two sides. It needs 2n interpolated reads per direction instead of 2n+1. At 1080p that reduces Low from seven reads to six per direction.

The outermost positive texel moves from 2n to 2n−1. During setup a binary search adjusts the Gaussian width until the new full-radius kernel has the original second moment. Across all ten combinations of strength and 720p or 1080p height, the resulting difference was below 0.0003 working pixels squared. Both kernels have unit mass to within 0.0000001.

This check alone misses a significant failure. Near the foreground the shader contracts all offsets by up to 55%. The new pairs then interpolate across different texel boundaries. The [impulse check](blur18-audit.mjs) compares the original and modified one-dimensional kernels using half the sum of absolute differences between their normalized weights. Zero means identical weights. The maximum spans 12 radius factors from 1.00 through 0.45 in 0.05 steps.

| Strength at 1080p | Full radius | Maximum |
| --- | ---: | ---: |
| Very low | 0.000045 | 0.083739 |
| Low | 0.002296 | 0.247994 |
| Medium | 0.004367 | 0.380739 |
| High | 0.001629 | 0.396460 |
| Very high | 0.013159 | 0.445279 |

These distances measure redistribution of filter weights. Actual image error depends on neighboring colors and coverage. The `guard18` variant keeps the original taps in the two unused components of each uniform entry. It switches to them wherever the radius narrows. A full-radius kernel can still reach an edge, so both variants require image checks.

## Color transfer

`srgb18` uses the WebGPU canvas's sRGB view for the final conversion. It leaves the camera texture, the foreground exclusion step and the blur buffers untouched. It requires a compatible canvas view format and matching render target. Verify the presentation texture after a resize and check for unexpected color changes after bitmap transfer.

`dual18` also creates an sRGB sampling view of the uploaded camera texture. Only the final full-resolution foreground read uses that view. Guidance needs the original code values. Foreground exclusion must still decode after bilinear interpolation to preserve the original sampling order. The extra read in mixed pixels may cost more than the arithmetic it replaces.

`color18` uses a cubic numerator and quadratic denominator for the nonlinear branch of each transfer function. Encoding uses the square root of linear light as the independent variable. Decoding uses the sRGB component directly. The [fit](blur18-audit.mjs) iteratively reweights 4,096 samples and matches the linear branch at the knee and the white endpoint. In scalar arithmetic the curves remain monotone and differ from the reference by less than 0.01 output levels across all 65,536 normalized 16-bit inputs. The full image also depends on intermediate rounding, premultiplication and normalization by small background weights.

`cubic18` eliminates the rational denominator. Nonlinear decoding writes the normalized input raised to 2.4 as its square times a cubic in its square root. Encoding uses a cubic in the fourth root of linear light. The fits enforce the two endpoints, and the decoding fit uses the slope of the inverse curve to give dark colors more weight. Over the same scalar inputs the largest errors were below 0.025 output levels for decoding and 0.08 for encoding.

## Reproduction

Run these from the meet directory.

~~~powershell
node --test benchmarks/hd/blur18.test.mjs
node benchmarks/hd/blur18-audit.mjs
~~~

The [tests](blur18.test.mjs) check the emitted shader text, staged and full-resolution correction order, incompatible modes, shared-row addressing, kernel moments and transfer error. They run without a GPU. Hardware compilation, color comparisons and timing require browser trials.

For those trials, pass the actual renderer source, a mode and its file name to `blur18(source, mode, file)`. Compare against the original renderer with the same model and input. Use `+` to combine distinct modes. `fast18` is shorthand for `tap18+edge18+color18`. Its name is only a test identifier. Use at most one endpoint test (`edge18`, `near18` or `sample18`), one transfer method (`color18`, `cubic18`, `srgb18` or `dual18`) and one center treatment (`tap18` or `guard18`). The guarded variant requires the two sampler passes and cannot run with `tile18`. The WebGPU-only modes are `near18`, `sample18`, `srgb18`, `dual18` and `tile18`.
