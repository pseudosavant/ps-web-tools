# Camera performance in Room to Meet 0.3.0

December 22, 2026 · Edge 159.0.4402.55 · Ryzen 5 5500U with integrated Radeon graphics

[Playback](measurements/playback21.csv) · [Each call](measurements/calls21.csv) · [GPU experiments](measurements/kernels21.csv) · [Reproduction](method21.md) · [Noise comparison](noise21.html) · [Framing comparison](framing21.html)

**The largest XL mask used about 22% less WebGPU buffer storage and 40% less live WebGL 2 texture storage.** At 1080p, the new build averaged 27.77 displayed fps with the 1280-wide XL mask and 28.65 fps with the 1024-wide XL mask. The latter delivered a median 29.23 fps in ten-second windows with adaptive XL. A steady 30 fps on this laptop remains out of reach for the full two-endpoint call.

For everyday calls, keep 720p and Automatic detail. For a large view on this laptop, try **Allow 1080p with effects** and **XL · WebGPU**. Let the app choose the mask size. For a grainy HD camera, try **Reduce camera grain**.

## What reached the other tab

The test used a 30 fps recorded camera, a preview, two local WebRTC endpoints and VP8 on one laptop. Both pages were visible. We kept the camera, preview, viewing sizes, order and time windows consistent across the [0.2.0 baseline](https://github.com/pseudosavant/ps-web-tools/commit/b671fbf8d15fb011d8e19e71c3b28ec542d59d89) and the release. Fixed tests lock both output and segmentation dimensions. Adaptive tests allow fallback and recovery. Each row includes both viewing orders. The sender does extra work during the eight seconds of settling per call. The receiver and energy columns use only the measured windows.

The 16 original-input calls contributed 32 minutes of measured playback, four minutes per build per setting. Each cell shows the baseline followed by the new release. A display gap is a gap of at least 100 ms between expected presentation times in the video frame callbacks. The browser's dropped-frame counter is independent.

| Output and mask | Displayed fps | Decoded fps | Dropped frames | Display gaps | Browser CPU ms / displayed frame | Package mJ / displayed frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 720p Automatic | 28.28 → 28.88 | 29.71 → 29.69 | 346 → 193 | 12 → 6 | 52.55 → 52.08 | 379 → 371 |
| 1080p XL adaptive | 28.30 → 28.65 | 29.55 → 29.62 | 304 → 233 | 18 → 12 | 102.85 → 100.21 | 381 → 377 |
| 1080p XL fixed 1024 × 640 | 27.66 → 28.65 | 29.46 → 29.30 | 432 → 156 | 31 → 12 | 105.40 → 99.24 | 390 → 377 |
| 1080p XL fixed 1280 × 768 | 26.15 → 27.77 | 28.39 → 29.16 | 538 → 335 | 151 → 53 | 120.70 → 109.02 | 413 → 389 |

All 1080p samples in these four sets stayed at 1920 × 1080. The adaptive XL runs settled on 1024 × 640. Across the new adaptive runs, 13 of 24 ten-second windows averaged at least 29 fps. One order improved from 28.18 to 29.28 fps and the other declined from 28.41 to 28.02. The two fixed XL sizes improved in both orders. These are observations from repeated calls on one machine. The small changes are within plausible run-to-run variation.

The adaptive XL sender spent an average 13.41 ms per encoded frame. The receiver spent 10.68 ms per decoded frame. The browser pipelines these operations with effect processing and display. Adding those times would give a misleading frame-rate estimate.

### Power and CPU

The [Windows package counter](https://learn.microsoft.com/en-us/windows-hardware/drivers/powermeter/energy-meter-interface) averaged about 10.78 W across full-HD calls for both builds. The 720p default averaged 10.72 W for each. For comparison, three five-second windows between tests ranged from 2.99 to 4.60 W. The meter includes other system activity. It excludes the laptop screen and other components.

The largest XL setting used 9.7% less browser CPU time and 5.8% less package energy per displayed frame. Average CPU occupancy fell from 3.15 to 3.03 cores. At 720p it rose from 1.49 to 1.50 cores. A lower cost per displayed frame at similar power means more visible frames for a given energy budget. The experiment provides no evidence of a longer call on battery.

## From camera to composited frame

The [WebGPU renderer](../../longpipe-webgpu.js) imports eligible VideoFrames and turns them into an 8-bit camera texture once at the beginning of the existing GPU command batch. Inference, edge refinement and linear-light blur can then share it. [WebGPU external textures](https://www.w3.org/TR/webgpu/#external-texture-creation) give the browser control over YUV conversion. The renderer keeps the browser copy path for bitmaps, scaled, cropped, rotated and mirrored sources, or if compilation or first use fails. The camera frame stays alive until submission. Repeating external sampling throughout the graph cost more and changed some pixels.

For each pair below the input was the same four 1920 × 1080 I420 video frames. We compared the full render loop with Low blur and closed the returned bitmaps. Each variant rendered seven frames per timed batch, then waited for GPU completion. The order alternated over 18 pairs. The last column is the median saving across matched pairs.

| Segmentation grid | 0.2.0 ms/frame | 0.3.0 ms/frame | Paired saving |
| --- | ---: | ---: | ---: |
| 448 × 256 | 9.37 | 5.71 | 36.4% |
| 640 × 384 | 13.16 | 9.31 | 28.8% |
| XL 1024 × 640 | 17.26 | 13.22 | 22.6% |
| XL 1280 × 768 | 20.26 | 16.24 | 20.1% |

The new renderer won all 72 paired batches in the four I420 comparisons above. The [complete table](measurements/kernels21.csv) covers 4,413 timed batch pairs across 247 comparisons, including unsuccessful variants. Sampled raw masks and final pixels matched exactly. With 720p RGBA frames and Very low blur, paired savings were 29.2%, 21.5%, 17.7% and 15.9% at widths 448, 512, 640 and 1024. These batches isolate the renderer. They leave out camera capture, transfer to the worker, WebRTC, encoding, decoding and receiver display. They also reuse inputs. A live call can behave differently.

We repeated the GPU tests with timestamp queries. In the 1024-wide XL test, inference took 11.00 ms, conversion 0.34 ms, history 0.46 ms and final composition 0.72 ms. Sequential profiles can change the picture substantially. For example, the 1280-wide instrumented run took 21.98 ms on the release and 20.98 ms on the control. The alternating test above is the more useful throughput comparison. Timing variation also affected the WebGL 2 runs, including an unchanged 448-wide graph.

## Memory and kernel changes

| Model | WebGPU buffers before → after | WebGL 2 textures before → after |
| --- | ---: | ---: |
| HD 640 × 384 | 12.39 → 7.54 MB | 24.26 → 19.66 MB |
| XL 1024 × 640 | 22.79 → 18.33 MB | 33.11 → 20.05 MB |
| XL 1280 × 768 | 30.37 → 23.70 MB | 49.28 → 29.69 MB |

These are decimal MB. The WebGPU numbers count the model's requested buffers. The WebGL 2 numbers count live model textures after graph construction. A reused texture can be allocated before an old one is released. Actual peak device memory and bandwidth depend on the driver. These totals exclude the external frame, browser copies, compositor, video codec, executable programs and other applications.

- **WebGPU.** The [first convolution](../../longpipe-integer.js) reuses nine input reads for four groups of four output channels per invocation. The following spatial filter reads adjacent pixels from the same plane and packs the result as signed bytes. The arithmetic order stays the same. After the last consumer finishes, two work buffers alternate and a third holds scales. Residuals, skip features, fixed borders and history stay separate. The smaller model stores one opacity value per pixel. [XL](../../longpipe-xl.js) stores three half-precision camera channels in place of four. The model weights and downloads are unchanged.
- **WebGL 2.** The [HD and XL graphs](../../longpipe-network.js) reuse hidden feature textures. A two-channel half-float texture holds the intermediate pair and a single channel holds final opacity when supported. A rejected target can fall back to RGBA. The unchanged smaller grids keep their original textures. On the 1080p input with Low blur the 640, 1024 and 1280 grids saved 4.5%, 4.9% and 2.0% in the paired tests. With 720p Very low blur the respective changes were −2.7%, +1.9% and +2.1%. The clear benefit here is the reduction in live texture size.

## Encoders and picture quality

A separate pair of order-reversed tests asked for hardware H.264 and another asked for VP9. The VP8 controls are different for these two series. In the H.264 series, average browser CPU use fell from 2.84 to 1.53 cores and playback rose from 27.56 to 28.90 fps. But the AMD encoder sent only 394 to 413 kbps under the same 3.5 Mbps ceiling. In the shorter VP9 series, playback rose from 26.80 to 28.42 fps. VP9 took longer to encode and less time to decode. Its first run had more display gaps.

A separate [matched picture comparison](measurements/picture21.csv) used the processed 1080p XL camera as the reference. The [marker probe](codec18.md) matched 164 pairs across six calls. It measured six native-width strips per picture. These runs are for picture quality only.

| Codec | Matched pairs | Mean absolute RGB error, 0–255 | Retained luma gradient |
| --- | ---: | ---: | ---: |
| VP8 | 55 | 1.53–1.56 | 92.3–92.5% |
| H.264 | 54 | 4.50–4.64 | 54.5–56.2% |
| VP9 | 55 | 1.05 | 93.8–93.9% |

Retention measures how much of the processed reference's brightness gradient is present in the decoded picture. Larger values mean stronger aligned contrast. Each codec matched a different subset of frames. The common subsets were only five and one frame IDs per round. Treat these as short device-specific checks. **Keep the browser's codec negotiation.** VP9 merits a longer two-device trial. Forcing H.264 on this driver would trade away too much picture detail.

## Reduced frame rates

At 720p, a 15 fps cap lowered average browser CPU use from 1.74 to 1.08 cores and delivered 14.82 fps. Package power only moved from 10.78 to 10.76 W. Choose that cap for lower CPU use if the reduction in motion smoothness is acceptable.

The 24 fps test exposed a second speed limit in the direct camera reader. A 30 fps camera reduced to 24 fps can legitimately deliver frames 33 ms and 67 ms apart. The old limiter rejected some 33 ms gaps. The release now checks the device's processing ceiling in this path and uses the source rate to judge whether adaptive quality is keeping up. The camera preference and WebRTC sender ceiling still apply.

The initial 1080p XL cap check displayed 19.48 fps. In the final matched comparison, applying the fix raised 20.03 to 22.55 fps and reduced gaps of at least 100 ms from 91 to 34. The CPU cost rose from 2.02 to 2.24 cores as the browser processed more frames. A sender-only limit displayed 23.60 fps in another set but kept the camera and effects running at 30 fps, using 2.52 cores. The fix retains the capture limit.

## Are the edges still the same?

The 448, 640, 1024 and 1280 WebGPU graphs matched the raw baseline masks and final composited pixels on all **192 comparisons**. Each grid used four frames from 12 labeled videos. A separate [older XL parity suite](parity19.mjs) passed 64 frame pairs. Portrait replacement, Very low blur, I420 video, RGBA VideoFrames, ImageBitmaps and WebGL 2 were also checked. All shipping paths in these tests used the same model as before. The optional grain filter was disabled for parity.

These checks show that the new kernels preserve the observed moving edges. They do not remove every segmentation error in the original model. A high-resolution output does not imply the model processes a 1920 × 1080 mask. At 1024 × 640, for example, mean absolute opacity error before history was 3.04 points overall and 30.83 on moving pixels in this short sample. These figures use the network grid and a different weighting and frame count from the separate [crop study](region21.md).

## Alternatives we left in the lab

- The [16 matrix variants](matrix21.mjs), [spatial filters](depth21.mjs), [projection packing](project21.mjs), [fused blocks](fuse21.mjs) and [first-stage experiments](front21.mjs) tested workgroup geometry, weight order, reuse within a thread and combinations of passes. Several won on one grid and lost elsewhere. The four-group planar first layer with the smaller buffers won 9.0% on the 640 grid and 5.7% on the 1280 grid in the repeat runs before the camera transfer change.
- [Narrower color formats](color21.mjs) could change the mask or final RGB values. We kept all three original camera components at their original precision. Reordering the three halves or eliminating a fourth component is independent of weight quantization.
- At 384 × 224 a packed version was 58.3% faster in the short batch test. Playback rose from 24.22 to 29.18 fps in a single pair of 36-second calls. Across 72 labeled frames, mean opacity error changed from 3.727 to 3.729 points. Moving-pixel error improved from 32.87 to 32.63. Some pixels changed by the entire opacity range. This tiny grid is a fallback for constrained devices. It keeps its previous inference path pending more edge testing.
- Importing a VideoFrame once won the isolated transfer test. The four shorter input-only calls, before the kernel and memory changes, averaged 28.54 fps on the old copy path and 27.94 fps with a single GPU conversion. The end-to-end results above measure the complete combination. They cannot assign an individual playback win to that conversion.
- A further experiment sampled the original 1080p camera once into a 720p texture. The [resize variant](input21.mjs) saved 18–37% in short isolated tests and matched the sampled frames. Four separate 720p calls went from 29.43 to 28.20 displayed fps. One reversed run accounted for most of the loss. The app keeps its existing resize path.

## Noise, framing and visible regions

**[Reduce camera grain](noise21.md)** is available in Camera settings with a background effect and an HD output limit. It is off by default. It checks the current image and adjusts only opaque foreground pixels. It leaves clean controls unchanged, skips lower resolutions, and uses no extra full-size texture or previous frame. On 14 simulated noisy clips the directional filter reduced RGB error by 31% and chroma error by 43% at 1080p. Faint details can soften. Try the [side-by-side demo](noise21.html).

In eight more calls with seeded grain, each comparison covered 160 seconds per setting. At 720p with Automatic detail, the browser displayed 29.23 fps without filtering and 29.25 with it. CPU occupancy went from 1.44 to 1.48 cores. At 1080p with the 1024-wide XL mask, playback went from 29.22 to 29.54 fps and CPU occupancy from 3.01 to 2.96 cores. Power changed by less than 0.02 W in both sets. The samples show no clear playback penalty. They do not establish that denoising makes playback faster.

**[Gentle framing](framing21.md)** waits for sustained movement before adjusting the local view of a cropped camera. A bounded glide, a pause between moves and a limit on total travel keep it steady. On the measured square tiles, average eye offset fell from 9.92% to 6.00% of tile width. Travel fell 37% relative to the earlier controller. The detector is still an experiment. The [illustrated demo](framing21.html) needs no camera. Live meetings do not load a face detector or exchange face positions.

**[Square-tile feedback](region21.md)** tested a one-bit permission to reduce the region that needs a sharp foreground. The sender still outputs the full frame with the exterior filtered. The smaller XL crop saved about 16% of GPU time, or about 8–9% with room for gentle panning. At the 1024 grid, lost foreground opacity near the sides rose from 2.46 to 6.11 points with the tighter crop. Keeping the full encoder preserved the visible pixels but saved little time. No crop hints are sent by the app.

## Limits and next tests

These results cover one plugged-in Windows laptop. Two local endpoints share its CPU, GPU and thermal limit. No physical webcam, second machine, real network congestion, physical phone or battery-discharge test was used in this round. A browser can choose another video codec or change actual output dimensions under load. For the next comparison, put playback on a separate machine, check several camera formats and repeat the package measurements at a fixed delivered frame rate.
