# Camera choices in Room to Meet 0.4.0

December 22, 2026 · Edge 159.0.4402.55 · Ryzen 5 5500U with integrated Radeon graphics

[Call measurements](measurements/calls22.csv) · [Picture measurements](measurements/picture22.csv) · [Kernel measurements](measurements/kernels22.csv) · [Moving-edge tests](mask22.md)

## What the switch does

**Settings → Camera → Framing and video quality → Prefer hardware encoding** starts on. It applies to outgoing camera video. Screen shares and the other person's choice stay independent.

1. Establish the call with the complete list of mutually supported formats. Start sending right away.
2. For each camera sender, check the negotiated formats with [Media Capabilities](https://www.w3.org/TR/media-capabilities/#dom-mediacapabilities-encodinginfo). Keep the profile and packetization mode. On this laptop, checking just the H.264 media type missed efficient configurations.
3. Pick the first supported, smooth format matching the power preference in the negotiated order. Ask the [WebRTC sender](https://www.w3.org/TR/webrtc/#dom-rtcrtpencodingparameters-codec) to use it. A change in scale, rate, preference or negotiation can trigger a new selection.
4. Leave selection to the browser if a probe or codec switch is unavailable. Keep limits on frame rate, size and bandwidth even when an optional codec hint fails.

A browser's power estimate is a hint. It can differ from the running encoder, and a browser can withhold implementation details. In a local Room to Meet call, actual [WebRTC stats](https://www.w3.org/TR/webrtc-stats/#dom-rtcoutboundrtpstreamstats-powerefficientencoder) showed AMD H.264, then libvpx VP8, then AMD H.264 as we turned the preference off and back on. The remote video advanced in each step. The full app check used a simulated 640 × 360 camera. The following HD tests used a recorded 1080p30 source.

## CPU, playback and bitrate

The local two-tab test includes a preview, a 1920 × 1080 camera at 30 fps, Low blur, a fixed 1024 × 640 WebGPU XL grid, one WebRTC sender and one receiver. The camera ceiling was 3.5 Mbps. Each call had four visible five-second windows at alternating viewing sizes. The sender counters also cover settling time. There were two calls per codec with order reversed for the final build. The following are averages of runs b1 through b6.

| Outgoing codec | Actual payload Mbps | Sent fps | Displayed fps | Browser cores | Encode ms | Decode ms | Package watts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| H.264 | 0.423 | 29.57 | 28.64 | 1.75 | 27.03 | 3.61 | 10.79 |
| VP8 | 3.281 | 26.47 | 24.99 | 2.96 | 15.78 | 11.93 | 10.80 |
| VP9 | 3.502 | 28.05 | 27.41 | 3.05 | 17.82 | 5.05 | 10.78 |

These whole-browser CPU figures include both endpoints. Encode and decode time are elapsed time per frame. A hardware pipeline can have more latency even when the CPU is free. The [same package meter as the last study](STUDY21.md#power-and-cpu) includes the rest of the system. There was no clear power saving. None of these configurations reliably displayed 30 fps on this laptop. The short test windows and variable load limit the precision of small performance differences.

The two isolated endpoints withheld decoder names. A [separate probe](decoder22.mjs) kept both endpoints in a single page with the same prerecorded camera input at 1080p. It identified the following implementations after 75 decoded frames per codec.

| Codec | Encoder | Decoder |
| --- | --- | --- |
| VP8 | libvpx, software | libvpx, software |
| H.264 | AMD through Media Foundation, hardware | D3D11, hardware |
| VP9 | libvpx, software | D3D11, hardware |

Earlier short trials a1–a5 used the updated edge correction with the old workgroup. They include two profile checks. H.264 Baseline, Main and High modes negotiated profile IDs `42001f`, `4d001f` and `64001f`. They sent 437, 395 and 363 kbps respectively. Changing profiles did not explain or cure the undershoot. The shipping selection keeps the negotiated order among matching candidates. VP9 is included as a lab control.

**When to try software.** On this laptop H.264 freed CPU and kept playback smoother. If a viewer sees lost detail despite available bandwidth, turning the preference off is worth trying. Here that selected VP8. Another device may use a different efficient codec, support fewer profiles or use its own fallback under load. Decode support and encode support are separate.

## Picture quality

In [the earlier tests](STUDY21.md#encoders-and-picture-quality), each sender had the same 3.5 Mbps maximum. In the unmarked calls the AMD encoder delivered 394–413 kbps. VP8 delivered about 3.4 Mbps and VP9 delivered 3.16–3.49 Mbps. The [separate marked calls](measurements/picture21.csv) retained roughly 55% of the preview's aligned luma gradient for H.264, 92% for VP8 and 94% for VP9. The H.264 runs had about one tenth of the payload. Those numbers describe delivered pictures on this laptop. They cannot isolate codec efficiency.

For a second comparison, we kept the AMD cap at 3.5 Mbps and reduced the software caps to 350 kbps. We repeated in reverse order. This matched the **average payload**, with different frame rates. We matched the processed 1080p preview to the received picture by frame ID. Each pair compared six full-width strips. The probe and its extra readbacks affect timing, so these frame rates should only be compared within this table.

| Codec | Mean actual kbps | Mean encoded fps | Approx. kilobits per frame | Matched pairs | RGB error out of 255 | Retained luma gradient |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VP8 | 326 | 5.05 | 64.6 | 38 | 2.79–2.86 | 74.3–74.8% |
| H.264 | 329 | 12.02 | 27.4 | 46 | 4.56–4.86 | 55.3–56.6% |
| VP9 | 330 | 6.00 | 55.1 | 35 | 2.57–2.77 | 74.1–76.5% |

Here the AMD path sent more pictures with fewer bits for each one. The software encoders kept more detail in each delivered picture. Only four frame IDs in the first round and one in the second were common to all three. Both the frame selection and different rates limit this comparison. The test cannot establish how the codecs would rank at the same frame rate and bitrate.

## Gentle camera framing

**Keep people in frame** starts off. The [viewer](../../framing.js) adjusts the horizontal crop of one visible remote landscape camera at a time. It leaves the original stream intact. Full frame and reduced motion take priority. The [motion controller](../../framing-motion.js) waits for a sustained shift and limits speed and total travel. A brief lean should leave the picture still. Conflicting faces suspend tracking. Screen shares and self view are excluded. In the gallery a sustained new speaker can take over without snapping the previous tile back to center.

[An earlier 42-frame comparison](framing20.md) found that the center of the upper third of a silhouette was a useful estimate, with 2.74% mean error as a fraction of image width. Using the whole silhouette yielded 4.41%. A 224-pixel eye detector was within 0.33% of the reference detector. This was an offline comparison against a proxy, with different detectors from the shipping configuration. Arms and other people can shift the silhouette. The viewer also lacks access to the sender's segmentation mask. Creating one again would be expensive.

The [local worker](../../framing-worker.js) uses a 160-pixel face check and a 320-pixel verification pass when needed. The [two local assets](../../vendor/framing/README.md) total 212,035 bytes and load on demand. Positions, observations and timing stay on the viewing device. The worker releases frames and clears its work areas after sampling. No face template is stored. The setting persists locally. See the [comparison and detector timings](framing21.md).

## GPU and mask

We tested 25 alternative kernels and workgroup shapes in [734 paired batches](measurements/kernels22.csv). For these isolated changes, every tested raw mask value and output pixel matched the original. Packing adjacent pixels into the same invocation for pointwise convolutions slowed all eight variants in the initial screen. The largest slowdowns reached 24%. Reading pairs of half-precision camera values and building larger output blocks sometimes helped. Those changes were less consistent across grids.

The [first XL convolution](../../longpipe-xl.js) now uses a 64 × 2 workgroup on the 1024 × 640 grid, including portrait. The first layer keeps its 16 × 8 shape at 1280 × 768. Both shapes launch 128 threads per group. The narrower image benefits from keeping more adjacent reads together on this device. The weights, arithmetic, buffer sizes and model downloads are unchanged.

| 1024-long-edge test | Control ms | 64 × 2 ms | Median paired saving | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| I420 Low, initial | 16.01 | 15.57 | 7.02% | 6/10 |
| I420 Low, repeat | 12.96 | 12.71 | 4.83% | 17/24 |
| I420 Low, third run | 12.63 | 12.18 | 3.70% | 11/16 |
| I420 Very low | 12.21 | 12.20 | 0.43% | 16/30 |
| Portrait bitmap, Very low | 14.11 | 13.48 | 2.62% | 11/16 |

Timings are for synchronized render batches divided by frame count. The first two columns are separate medians. The saving uses within-pair percentages. These are small, device-specific gains. The 1280-wide landscape runs with this shape were 1.65% and 0.52% slower by paired medians. A 64 × 1 shape was faster in one landscape screen but only won 16 of 30 repeat pairs and lost the portrait comparison.

With the new motion correction and workgroup shape together, 24 Low blur pairs per size showed median savings of 0.92% at 1024 and 1.70% at 1280 over 0.3.0. The smaller result changed sign with test order. The raw masks still matched. The output differed at the intended edges. Expect similar rendering cost overall.

[397 settings and two full shader candidates](mask22.md) led to a small adjustment for the two WebGPU XL sizes. The final pass advances a moving contour more at the start of a transition. A smooth correction near fully transparent and fully opaque pixels reduces faint trails. It uses the same two texture samples. It never feeds the adjusted boundary into the next prediction.

Across eleven labeled clips, pooled motion error fell from 23.214 to 23.007 points at 1024 × 640 and from 22.349 to 22.103 at 1280 × 768. Trailing error decreased by about 1.3% and flicker by about 1.1% at both sizes. One clip had more motion error at both sizes. Two small subjects missed entirely by the model stayed missing. Shader timing remained within the run-to-run variation. This improves the final opacity. It leaves the raw neural network output unchanged.

## Reproduction

Follow the [local study setup](method21.md). Use a fresh disposable browser with WebGPU, the locally prepared I420 recordings and the earlier Git history. The [decoder check](decoder22.mjs) uses the same simulated source and one page so that the browser can identify both endpoints. No camera, public discovery relay or STUN service is used.

- Set `ENCODER22=1` and run `npm run test:call` for the hardware-specific app check. It expects this Edge configuration to switch successfully in both directions. Other browsers can decline the preference. Run `node benchmarks/hd/decoder22.mjs` with `TEST_CAMERA` set to the unmarked recording for the independent decoder test.
- For [call measurements](measurements/calls22.csv), use the local `call21.mjs` setup with `RECEIVER19=xl1024`, `HEIGHT19=1080`, `BLUR19=low`, `ENERGY21=1`, `DECODER22=1`, `WINDOWS19=1` and `WINDOW19_MS=5000`. Each row identifies the variant and viewing order. Save each JSON result under the indicated ID in `LAB`. Use `node benchmarks/hd/results21.mjs` with the IDs to produce CSV.
- Use the [marked picture procedure](method21.md) with `BITRATE22=350` and `DURATION_MS=22500`, leaving hardware at the normal cap. After restoring `LAB` to the results folder, set `STUDY22=1` and run `node benchmarks/hd/picture21.mjs picture350.log`.
- For the [kernel experiments](trials22.mjs) set `STUDY22=1` to use the [0.3.0 control](https://github.com/pseudosavant/ps-web-tools/commit/44825d35a1cd1b2cc01ccb70a5c45e91517c9497). For I420 set `YUV21=1`. Run `node benchmarks/hd/gpu21.mjs compare 1024,1280 shape64x2 pair41 load11 pair22` with `BATCH=7`, `ROUNDS=24` and `NFRAMES=8` for the repeat. For per-layer timings change `compare` to `layers` with 32 rounds. The [CSV](measurements/kernels22.csv) lists the other configurations. Use `kernels21.mjs` with each result file's stem for aggregation.
