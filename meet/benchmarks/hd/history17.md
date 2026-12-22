# Smaller masks and history textures

These tests use the WebGL 2 and WebGPU renderers from [beta 16](STUDY16.md). The [trial transforms](history17.mjs) change texture formats at startup. They keep the fitted weights, motion features, history reset logic, sampling and draw counts intact. The choices below apply to a single segmentation model and its own correction history.

## Which channels carry information?

- `mask16` keeps half precision on WebGL 2 and drops unused channels. The last pair of features uses RG16F and the raw opacity uses R16F. XL also has a second pair at a smaller grid. Both fused heads read only XY for these feature textures. The motion shader reads only the red channel of raw opacity. The camera and learned history keep all four components.
- `h8` adds normalized RGBA8 for both history textures. Each carries the corrected opacity and three camera colors. A normalized byte has a maximum rounding error of 0.196 opacity percentage points for a single value in range, assuming nearest rounding. Reusing those values in the next frame can amplify this error. The motion threshold and the guided upsampling weights also depend on color differences.
- `hi8` adds RGB10_A2 for the downsampled camera image. The camera alpha is always one. Ten bits per color leave at most 0.049 percentage points of rounding error for one normalized sample. Model activations and weight formats stay unchanged.
- `hib8` adds two SRGB8_ALPHA8 targets for blur. The hardware converts the color components on write and decodes on read. A correction to the premultiplied values before each store reduces the effect of rounding coverage separately.
- `wg8` changes only the two WebGPU history textures and their render target format to rgba8unorm. The network uses storage buffers and does not share the WebGL 2 texture layout.
- `wgb8` adds the same compensated blur experiment to WebGPU using rgba8unorm-srgb.

## Storage avoided

These are cumulative logical texture bytes saved per active renderer at 1920 × 1080 output. The columns compare each mode with its original backend. WebGPU tests here use only the Small and HD model layouts. Dimensions refer to the network, not the delivered picture.

| Input | mask16 | h8 | hi8 | hib8 | wg8 | wgb8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small 448 × 256 | 802,816 | 1,720,320 | 2,179,072 | 3,215,872 | 917,504 | 1,954,304 |
| Small 512 × 288 | 1,032,192 | 2,211,840 | 2,801,664 | 3,838,464 | 1,179,648 | 2,216,448 |
| HD 640 × 384 | 1,720,320 | 3,686,400 | 4,669,440 | 5,706,240 | 1,966,080 | 3,002,880 |
| XL 1024 × 640 | 4,751,360 | 9,994,240 | 12,615,680 | 13,652,480 | | |
| XL 1280 × 768 | 7,127,040 | 14,991,360 | 18,923,520 | 19,960,320 | | |

Let N be the number of input pixels. With the fused head, raw opacity saves 6N bytes. The pair at half width and height saves N. XL saves another 0.25N at quarter dimensions. History saves 8N across the two targets. The camera saves 4N. Blur saves 8 × 480 × 270 bytes at this output size. In an alternating model trial, the separate reference graph and extra fusion textures are unaffected.

For HD the WebGL `h8` change saves 3.52 MiB of live texture data. Counting just one read and one write of each new feature pair and opacity value, plus one read of the prior history and one write of the current one, gives 5,406,720 fewer logical bytes per frame. At 30 fps this is about 155 MiB/s. This arithmetic omits additional taps, caches, tiling, format conversions and physical alignment. Driver allocation and DRAM traffic may differ substantially. The test replaces mutable storage on existing handles during setup, so initial allocation can still peak higher.

## Why blur needs a separate test

The linear-light blur stores weighted color and the squared background coverage together. A tiny nonzero numerator can survive sRGB conversion while coverage rounds to zero. Dividing by the compositor's small denominator floor then produces an unexpectedly bright color. The compensated shaders choose a representable coverage first, preserve zeros, give positive weights at least one byte level and scale the premultiplied color to match.

The [arithmetic check](history17-light.mjs) tries all 65,536 one-channel 8-bit color and opacity combinations. A second set alternates each color with its inverse in a checkerboard. The neighboring opacity rises by 0.04 up to one. Both cases simulate the isolate store, a three-tap horizontal convolution with weights 0.25, 0.5 and 0.25, the constant vertical pass that results, and the compositor. Each error is measured in final 8-bit output levels against the same calculation with unquantized intermediates.

| Storage | Uniform mean | Worst | Errors above 4 | Checker mean | Worst | Errors above 4 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Linear RGBA8 | 1.244 | 9 | 4,494 | 1.344 | 36 | 4,140 |
| sRGB with independent coverage | 0.570 | 58 | 967 | 0.792 | 45 | 1,191 |
| sRGB with compensation | 0.072 | 2 | 0 | 0.552 | 39 | 917 |

The compensated variant still distorted high-contrast transitions near opaque edges in this deliberately difficult case. Keep the blur targets at FP16 pending a stronger solution. The synthetic calculation approximates linear-light filtering. It does not measure real images, the exact production tap positions, hardware conversion or temporal model errors. Opacity-only scores cannot show this defect.

## Reproduce

From the meet directory, run the [tests](history17.test.mjs) with a Node version supporting Float16Array. The mock graphics context constructs both live and offline model graphs and checks their texture layout. The tests do not need a webcam.

~~~powershell
node --test benchmarks/hd/history17.test.mjs
node --input-type=module -e "import {error17} from './benchmarks/hd/history17-light.mjs'
for(const m of ['linear','srgb','compensated']) console.log(m,error17(m),error17(m,true))"
~~~

For WebGL trials apply `history17(source,mode,file)` to `longpipe-history.js` and `longpipe-webgl.js` when serving the local worker. For the matching streamHold replay apply it to `benchmarks/hd/motion-next.js` and `benchmarks/hd/renderer.js`. The older `temporal.js` replay path also supports normalized history, with signed latent state kept in the original floating-point format. For WebGPU transform `longpipe-webgpu.js` in both paths. Use one mode per module graph so module caching cannot mix formats.
