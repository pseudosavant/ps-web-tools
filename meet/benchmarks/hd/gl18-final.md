# Delayed WebGL matrix conversion

[gl18-final.mjs](gl18-final.mjs) exports `variant(source)`. Pass in the text of the unmodified beta 17 `longpipe-network.js`. It returns a standalone module with the original startup graph. The benchmark helper and the experimental operator wrappers are absent from that output. The result does not change camera defaults or the WebGPU path.

## What changes

The existing asynchronous specialization queue is the only entry point. The application reserves the 640 × 384 HD and 1024 × 640 or 1280 × 768 XL mask sizes for desktop. Portrait transposes the dimensions. Smaller masks, missing parallel compilation, other shapes and other texture formats stay on their current paths. The network itself knows the mask dimensions and tier. It does not independently identify the device. If a future mobile setting makes these same sizes available, consider an explicit device gate before enabling it.

The candidate reads two RGBA32UI texels for each 4 × 4 matrix. Each lane holds the two original binary16 values in the original order. The shader unpacks them before the same floating point multiply and accumulation. There is no additional quantization. The two reads carry the same 32 bytes as the four original RGBA16F reads. The direct view requires little-endian storage and aligned binary16 weights. An unrecognized load sequence, shape or alignment keeps the normal sampler.

Only the already-specialized dense convolution, residual projection and concatenated convolution can change. This covers 27 HD matrices or 56 XL matrices. The exploratory `glPair18` also rewrote an upsampling convolution at startup. Excluding that operation allows the existing first frame to stay unchanged.

## Failure handling and costs

- The worker checks for completed compilation after a protected frame. It creates the new integer texture only after the new program links. It runs that program on a separate one-pixel target with the real operator inputs. The first upload and draw must both pass WebGL error checks.
- Until then, the current program, sampler list, weights, framebuffer and live output remain available. Successful validation replaces the program and samplers in a single worker turn. A rejected program, failed allocation or failed draw leaves this layer on its working program. The remaining layers use ordinary specialization. Earlier validated changes stay active.
- The scratch target is eight logical bytes. During a trial, one old matrix and one new matrix coexist. The largest extra weight texture is 189 KiB for HD and 1,044 KiB for XL. These logical sizes exclude driver padding and deferred deletion. The upload reads the original buffer without another CPU copy.
- The one-pixel draw checks resource compatibility. It cannot detect a driver returning an incorrect number without an error. A lost context still needs the application's existing protected renderer recovery. The optional pass does not select a raw camera feed.
- Each successful conversion adds a draw and two `getError` calls during specialization. Those checks can stall. Measure cold starts, rotation, model upgrades and early frame gaps separately from warmed batches. The scratch draw uses the pinned backend's operator prototype. Review the implementation again if the backend or shaders change.

## Verification

Run `node --test benchmarks/hd/gl18-final.test.mjs` from `meet/`. These checks construct the real graphs with fake GPU resources and inject failures. They do not test hardware.

Use `verifiedVariant(source)` only for synchronized lab runs. It rejects a benchmark if the expected number of matrices did not switch. Apply the transformation **after** `override18` so that the reference module in `glParity18` still contains the baseline. Use `activated18` in speed and profile modes, and `glParity18` in RGB mode. Compare both orientations, moving inputs and low and strong blur. For real-time calls use `variant(source)` to retain the live failure behavior.
