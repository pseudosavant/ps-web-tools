# Multiresolution masks and 1080p calls

Room to Meet beta 15 · December 21, 2026

**Recommendation.** Keep Automatic for calls. Beta 15 ships the faster WebGL blur and edge checks. The [joint video fits](joint.md) and the new multiresolution decoders are research candidates. The production models, blur strengths, codec selection and automatic output limits are unchanged. The app never loads the training tools, clips or experimental weights.

This study ran in Edge 159.0.4402.55 on a Ryzen 5 5500U with integrated AMD Radeon graphics, device 164C, driver 31.0.21923.11000. The WebGL path uses ANGLE and Direct3D 11. The goal is low, steady processing cost at 1080p30 and a clean mask during movement. The tables measure these separately. We ran 39 WebRTC trials totaling 594.5 measured seconds. Each trial used a fresh sender page and receiver context.

- **Best speed and quality balance.** HD 640 with the learned multiresolution pass took roughly 14 to 15 ms per frame in the initial worker test. It improved all seven mean errors on 22 labeled clips. It displayed 23.19 to 28.26 fps in four fixed 1080p calls. Its whole-frame opacity error remained 45% above full XL.
- **Closest to full XL.** XL 1024 with the same pass came within 0.07 percentage points of full XL on mean whole-frame error. Moving edges were worse. A receiver displayed 17.54 to 18.28 fps in the two longer trials. Full XL showed 12.49 to 14.34 fps across the fixed 1080p trials.
- **Most reliable speedup.** The optimized WebGL blur compositor won all 50 paired confirmation trials. At Low blur its median cost fell from 2.690 to 2.179 ms. That gain is too small to deliver XL at 30 fps by itself.

No candidate sustained full XL quality and 30 displayed fps. The research models use frozen encoders. I would next train a compact model to predict which regions need a second look, including apparently certain foreground and background. It could use the encoder features and the previous frame to flag missed regions. The current refinement pass is most useful after the model has located the person.

## The 30 fps target

The camera source is a 1920 × 1080, 30 fps replay of [a real meeting-style recording](webcam.md) with a headset and fast hand movements. We looped ten seconds without rescaling. The source dataset can include interpolated or compressed frames. Edge ran the sender and its preview in one browser context and the receiver in a second context on this laptop. The call had video only. There was no external network link or physical camera. This puts both encode and decode on the same machine.

Displayed fps uses the difference in total frames minus drops from the receiver video element divided by elapsed time. Preview uses video frame callbacks. Gaps count intervals of at least 100 ms between receiver callbacks. They can include browser scheduling stalls. The short trials use VP8 through libvpx. The longer comparison also tests H.264. Two seconds of warmup are excluded. [Every trial](measurements/call15.csv) includes the encoder, negotiated size, observed minimum height, frame rates and mask counts.

### Forced 1080p

The [test runner](run.mjs) can hold the output at 1080p even when the app would reduce it. The test checks the output height, the final inbound video dimensions and the minimum observed height at receiver video callbacks. The blur level is Low. Each row covers 14 seconds. The second series reverses the order of the first three candidates. HD 640 without a version suffix includes the beta 15 compositor. XL 1280 is the full XL model. The size after a model name gives the network input dimensions or its long edge. Each row in a series ran in the order shown.

| Run | Mask | Minimum output | Preview | Encoded | Decoded | Displayed | Gaps |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| locked | HD 640, beta 14 | 1080p | 26.78 | 25.33 | 25.26 | 23.05 | 26 |
| locked | HD 640 | 1080p | 29.71 | 29.55 | 29.41 | 25.69 | 3 |
| locked | HD 640 + pyramid | 1080p | 28.93 | 28.69 | 28.62 | 28.26 | 5 |
| locked | XL 896 × 512 | 1080p | 27.28 | 26.33 | 26.19 | 23.69 | 24 |
| locked | XL 1024 | 1080p | 23.28 | 21.90 | 22.05 | 19.19 | 48 |
| locked | XL 1280 | 1080p | 19.00 | 16.27 | 15.98 | 13.99 | 61 |
| revLock | HD 640 + pyramid | 1080p | 26.57 | 24.69 | 24.61 | 23.19 | 24 |
| revLock | HD 640 | 1080p | 25.64 | 24.55 | 24.41 | 21.34 | 30 |
| revLock | HD 640, beta 14 | 1080p | 28.28 | 26.98 | 26.98 | 24.34 | 11 |
| lockExtra | HD 640 + original cascade | 1080p | 28.93 | 27.90 | 27.90 | 27.33 | 6 |
| lockExtra | Joint HD | 1080p | 28.57 | 27.20 | 27.27 | 25.91 | 12 |
| lockExtra | Gentle HD + pyramid | 1080p | 29.43 | 28.54 | 28.54 | 26.26 | 6 |
| lockExtra | HD 640 + original cascade | 1080p | 28.71 | 27.62 | 27.69 | 26.19 | 10 |

The HD pyramid reached 28.26 displayed fps in one order and 23.19 in the other. The corresponding HD runs reached 25.69 and 21.34. Even the same HD with the original cascade varied by 1.14 fps within a series. The full XL trial fell to 13.99 displayed fps with 61 gaps. The 1024 input raised that to 19.19. Smaller XL inputs sacrificed accuracy on the annotated tests below.

Both versions of HD with the default detail shader lost frames between decoding and playback. For example, the first beta 15 HD trial decoded 29.41 fps and displayed 25.69 fps. Receiver presentation and shared system load matter even when the model fits the frame budget.

### Comparing VP8 and H.264 at 1080p

We repeated four cases with 20 seconds per trial. We requested H.264 in reverse order and checked the negotiated codec and encoder in the outbound WebRTC report. All used Low blur. The minimum observed output height was 1080 in each run. Encoding cost is the encoder’s reported time per encoded frame. Encoding and GPU work can overlap.

| Mask | Codec | Encoder | Encode ms | Preview | Encoded | Decoded | Displayed | Gaps |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD 640 | VP8 | libvpx | 14.43 | 29.35 | 27.83 | 27.78 | 26.93 | 9 |
| HD 640 + pyramid | VP8 | libvpx | 16.23 | 27.10 | 25.67 | 25.63 | 24.03 | 27 |
| XL 1024 + pyramid | VP8 | libvpx | 19.19 | 23.20 | 21.28 | 21.28 | 18.28 | 73 |
| XL 1280 | VP8 | libvpx | 20.82 | 19.45 | 16.34 | 16.29 | 14.34 | 84 |
| XL 1280 | H.264 | AMD H.264 | 28.55 | 18.50 | 15.74 | 15.64 | 12.49 | 86 |
| XL 1024 + pyramid | H.264 | AMD H.264 | 32.19 | 23.90 | 22.18 | 22.13 | 17.54 | 70 |
| HD 640 + pyramid | H.264 | AMD H.264 | 29.65 | 29.90 | 29.13 | 29.08 | 27.33 | 5 |
| HD 640 | H.264 | AMD H.264 | 30.15 | 29.55 | 28.37 | 28.33 | 27.33 | 5 |

The AMD hardware encoder helped HD with a pyramid in this pair. Playback increased from 24.03 to 27.33 fps and gaps fell from 27 to 5. The H.264 run decoded 29.08 fps, close to the 29.90 fps local preview. Both XL variants displayed fewer frames with the hardware encoder. This is one trial per combination. Order and shared system load can affect the result. There is no clear case for forcing the same codec on every call.

### Real adaptation

Normally the app can reduce its output to 720p to preserve frame rate. A fixed mask size still allows this. A 720p minimum means that trial did not sustain 1080p. Only Automatic can also change its mask size in this comparison. Runs A and B used 14 seconds, C used 13.5 seconds and D used 15.5 seconds. D used Very high blur. Other effects rows used Low.

| Run | Mask | Minimum output | Preview | Encoded | Decoded | Displayed | Gaps |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| callA | Effects off | 1080p | 30.00 | 30.05 | 29.97 | 29.54 | 1 |
| callA | Automatic | 1080p | 29.07 | 28.54 | 28.48 | 27.62 | 2 |
| callA | HD 640, beta 14 | 720p | 29.43 | 28.83 | 28.90 | 28.61 | 3 |
| callA | HD 640 | 1080p | 29.07 | 28.41 | 28.33 | 27.34 | 4 |
| callA | HD 640 + pyramid | 720p | 28.93 | 28.41 | 28.41 | 27.55 | 5 |
| callA | XL 896 × 544 | 720p | 28.71 | 28.18 | 28.11 | 27.54 | 9 |
| callA | XL 1280 | 720p | 21.43 | 19.41 | 19.19 | 15.41 | 62 |
| callB | XL 1280 | 720p | 22.00 | 21.19 | 20.97 | 17.98 | 59 |
| callB | HD 640 + pyramid | 1080p | 28.50 | 27.54 | 27.68 | 26.47 | 11 |
| callB | HD 640 | 1080p | 30.07 | 29.54 | 29.54 | 27.97 | 1 |
| callB | HD 640, beta 14 | 1080p | 29.57 | 29.04 | 28.97 | 28.47 | 1 |
| callC | XL 1024 | 720p | 26.66 | 26.19 | 26.05 | 23.61 | 21 |
| callC | Gentle HD + pyramid | 1080p | 30.00 | 29.53 | 29.60 | 28.27 | 1 |
| callC | Joint Lean | 1080p | 30.00 | 29.75 | 29.75 | 26.20 | 3 |
| callC | HD 640 + original cascade | 1080p | 29.93 | 29.83 | 29.82 | 29.16 | 0 |
| callC | Joint HD | 1080p | 30.00 | 29.83 | 29.75 | 29.31 | 0 |
| callD | HD 640, beta 14 | 1080p | 29.98 | 29.37 | 29.37 | 29.05 | 0 |
| callD | HD 640 | 1080p | 29.74 | 29.27 | 29.20 | 27.33 | 1 |

Automatic spent 390 of 407 preview frames at a 448-pixel mask and the rest at 384. A 1080p image does not imply 1080p inference. Full XL reduced output size in both runs. The multiresolution HD version stayed at 1080p in one run and reduced it in the other. Both runs with the optimized HD compositor and the original detail network kept 1080p. This sample is too small to infer a change in fallback probability.

## A sparse multiresolution decoder

The original app already guides interpolation with camera colors and corrects uncertain opacity at output resolution. We tried moving the learned correction to an intermediate grid. For the 640 × 384 model, that gives three stages.

1. Predict person opacity and apply temporal correction at 640 × 384.
2. At 960 × 576, sample the actual camera. Fully opaque or transparent samples skip the expensive work. Elsewhere a color-guided estimate feeds a small neural network. It uses evidence at offsets of 1.5, 3.75 and 10 coarse texels to distinguish a local texture from a foreground transition.
3. Use the intermediate opacity and RGB for foreground exclusion and a final four-sample reconstruction guided by the 1920 × 1080 camera. All stages stay on one GPU. There is no per-frame CPU readback in a call.

This is spatially selective shading. The intermediate image itself is dense. Neighbors executing together on the GPU can limit the savings from early exits. The extra 640-model texture costs about 4.2 MiB in RGBA16F. The full image retains its aspect ratio. The network grid follows the model's existing proportions.

[Training](pyramid15.py) used the frozen HD decoder, 160 training portraits and 20 validation portraits from the [earlier split](compact.md). The fit saw 323,065 uncertain training samples and 40,376 validation samples at source resolution. It learns a bounded opacity adjustment. The inputs include the difference between native and coarse RGB, color-weighted and unweighted opacity, local color projection and opacity range. The [shader generator](pyramid15.js) uses the same features and FP32 constants. HD and the joint fits kept their FP16 weights. The XL family used the existing packed eight-bit XL weights. We made no new weight compression changes. The [WebGL worker](quant.md) expands those weights once, then computes in floating point. Packing fewer bits would change the download and initial load. It would leave the per-frame operations unchanged. We therefore prioritized processing time, missed frames and delivered resolution.

| Head | Inputs | Hidden units | Validation error | Background excess | Foreground loss |
| --- | ---: | ---: | ---: | ---: | ---: |
| Guided, before learned correction | 0 | 0 | 19.816 | 22.713 | 13.675 |
| Near | 8 | 8 | 17.356 | 19.325 | 8.351 |
| Three rings | 16 | 16 | 16.441 | 19.118 | 7.857 |
| Wider | 16 | 24 | 16.169 | 18.606 | 7.605 |
| Three rings with extra background penalty | 16 | 16 | 15.888 | 17.433 | 7.962 |

These sampled errors come before the final reconstruction. They cannot be compared directly with whole-frame results. The last head uses a 38% higher absolute-error weight on known background. It is called **pyramid** in the tables and `protect` in run names. The original cascade uses the same intermediate grid with the earlier detail shader. The single-pass candidates apply the correction directly at output resolution. The [screening runs](measurements/video15.csv) include the other heads and separate swaps of the decoder and the recurrent correction.

## Quality against annotated video

These are the same 22 short clips as the [beta 14 study](VIDEO.md), with the first eight frames per clip for every model. Scores across versions with different windows are not interchangeable. The clips contain recorded people composited over backgrounds. Each clip has equal weight. All numbers are mean opacity errors in percentage points, lower is better. Outline covers a 12-pixel radius at 720p. Fast measures edges changing by at least 64/255 between frames. Stable measures residual change at edges changing by at most 2/255. Excess and Missing measure opacity wrongly retained in the background and lost in the foreground outside the outline.

| Mask | Outline | Fast | Stable | Whole frame | Excess | Missing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HD 640 | 9.754 | 20.078 | 2.411 | 3.152 | 2.233 | 4.320 |
| HD 640 + pyramid | 9.576 | 19.888 | 2.282 | 3.110 | 2.209 | 4.284 |
| HD 640 + original cascade | 9.733 | 19.809 | 2.400 | 3.151 | 2.232 | 4.321 |
| HD 704 + pyramid | 9.118 | 19.896 | 2.276 | 3.351 | 2.659 | 3.941 |
| Joint HD | 10.825 | 21.043 | 2.321 | 3.103 | 1.446 | 6.631 |
| Gentle HD | 10.111 | 20.153 | 2.426 | 3.098 | 1.970 | 4.911 |
| Gentle HD + pyramid | 9.884 | 19.903 | 2.257 | 3.036 | 1.923 | 4.888 |
| Joint Lean | 11.197 | 21.143 | 2.192 | 3.570 | 1.847 | 4.626 |
| XL 1280 | 8.416 | 20.372 | 1.752 | 2.138 | 1.234 | 2.059 |
| XL 896 × 544 | 12.636 | 24.226 | 3.275 | 2.934 | 0.914 | 6.894 |
| XL 896 × 512 | 11.479 | 23.516 | 3.250 | 2.548 | 1.359 | 3.266 |
| XL 768 × 512 | 13.744 | 24.496 | 2.934 | 3.460 | 1.637 | 8.730 |
| XL 1024 | 9.310 | 21.465 | 1.840 | 2.095 | 1.054 | 2.289 |
| XL 896 × 512 + pyramid | 11.327 | 23.399 | 3.125 | 2.518 | 1.338 | 3.259 |
| XL 1024 + pyramid | 9.198 | 21.579 | 1.726 | 2.070 | 1.035 | 2.285 |
| XL 896 × 544 + pyramid | 12.512 | 24.104 | 3.166 | 2.916 | 0.905 | 6.900 |

HD 640 with the pyramid improved all seven mean errors including temporal change. It reduced outline error in 17 clips, fast error in 16, stable error in 20 and whole-frame error in 19. [Paired differences](measurements/paired15.csv) include the minimum and maximum mean difference after leaving out one clip. No single clip explained the improvement. These ranges are a sensitivity check. The window covers only about a quarter of a second per clip.

The pyramid lowered flicker by 5.4% versus current HD. Its fast score was slightly better than full XL on this window, but it closed just 13% of the outline error gap and 20% of the flicker gap. Whole-frame error was still 45% higher than XL. Raising the HD input to 704 improved outlines but retained more background. [Per-clip results](measurements/scenes15.csv) expose these tradeoffs.

### Where the difference matters

The HD pyramid beat full XL on fast motion in 14 of 22 clips. Its median paired error difference on this measure was −0.334 points. For whole-frame error the median paired difference was +0.129 points but the mean difference was +0.972. Two difficult scenes illustrate why the average matters.

| Scene and error | HD 640 | HD 640 + pyramid | XL 1024 + pyramid | XL 1280 |
| --- | ---: | ---: | ---: | ---: |
| 9, lost foreground | 31.16 | 30.96 | 2.43 | 1.52 |
| 20, retained background | 13.74 | 13.83 | 3.87 | 0.02 |

Scene 9 has a distant standing person with a raised arm. Scene 20 has a second person in the background. The labels treat that person as background, which may differ from the desired behavior in a real meeting. The refinement pass helps with ambiguous edges. It cannot recover an entire region if the coarse prediction is confidently wrong throughout it.

XL 1024 with a pyramid had lower mean whole-frame and stable-edge errors than full XL. It won on those measures in only 9 and 10 of the 22 clips respectively. Its fast motion error was 5.9% higher. The results do not establish that it generally beats XL.

## Real webcam comparison

We used four separate 1080p test recordings from [Microsoft VCD](https://github.com/microsoft/VCD). The first eight frames in each evaluation window match between candidates. One repeat of XL 1024 with the pyramid produced identical scores and appears once in the table. The first six score columns measure agreement with [Robust Video Matting](https://github.com/PeterL1n/RobustVideoMatting). This model is a fallible reference. The 18-pixel radius at 1080p has the same relative size as the annotated video test.

The last column measures absolute error against [288 visually inspected spots](webcam.md) on opaque foreground and background. They include headsets, hands, glasses, hair, clothing and visible gaps. The assistant chose the spots before seeing the candidate results. RVM itself scored 5.455 on them. The spots test specific errors and cannot establish hair or whole-image quality.

| Mask | Outline | Fast | Stable | Whole frame | Excess | Missing | Spot checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HD 640 | 10.929 | 18.774 | 0.673 | 2.992 | 1.537 | 0.582 | 4.498 |
| HD 640 + pyramid | 11.179 | 19.390 | 0.607 | 3.016 | 1.536 | 0.557 | 4.231 |
| HD 640 + original cascade | 10.853 | 18.633 | 0.683 | 2.982 | 1.537 | 0.583 | 4.500 |
| HD 704 + pyramid | 10.843 | 19.105 | 0.710 | 5.049 | 4.435 | 0.333 | 5.302 |
| HD 768 + pyramid | 10.791 | 18.949 | 0.542 | 5.149 | 4.669 | 0.258 | 5.337 |
| Joint HD | 10.817 | 19.165 | 0.974 | 2.675 | 0.465 | 1.613 | 6.690 |
| Gentle HD | 10.856 | 18.658 | 0.789 | 2.821 | 1.144 | 0.832 | 5.122 |
| Gentle HD + pyramid | 11.063 | 19.307 | 0.718 | 2.837 | 1.122 | 0.809 | 5.100 |
| Joint Lean | 10.978 | 19.005 | 0.886 | 2.341 | 0.311 | 1.079 | 7.761 |
| Joint Lean 768 | 11.331 | 18.466 | 0.938 | 3.960 | 2.602 | 0.895 | 7.561 |
| XL 1280 | 11.331 | 18.359 | 0.515 | 2.293 | 0.897 | 0.082 | 2.861 |
| XL 896 × 544 | 12.377 | 19.745 | 0.646 | 2.449 | 0.910 | 0.180 | 0.717 |
| XL 896 × 512 | 12.117 | 19.533 | 0.597 | 2.392 | 0.918 | 0.084 | 0.514 |
| XL 768 × 512 | 12.318 | 20.137 | 0.918 | 2.429 | 0.901 | 0.180 | 0.580 |
| XL 1024 | 11.266 | 19.060 | 0.541 | 2.261 | 0.881 | 0.085 | 1.069 |
| XL 896 × 512 + pyramid | 12.202 | 20.252 | 0.536 | 2.407 | 0.918 | 0.084 | 0.479 |
| XL 1024 + pyramid | 11.489 | 19.747 | 0.497 | 2.288 | 0.882 | 0.082 | 1.025 |
| XL 896 × 544 + pyramid | 12.501 | 20.468 | 0.597 | 2.468 | 0.911 | 0.175 | 0.709 |
| XL 896 × 544 + single pass | 12.531 | 20.499 | 0.602 | 2.472 | 0.911 | 0.175 | 0.707 |

The 640 pyramid reduced residual motion error on stable edges and did slightly better on spot checks. It disagreed more with RVM on moving edges. The jointly trained Lean decoder matched RVM well overall but lost more foreground at the inspected points. Increasing HD mask dimensions to 704 or 768 increased disagreement with RVM on background and worsened the spot score on these clips.

### Still portraits

For a separate check we used [18 P3M test images](measurements/portrait15.csv), rows 12 through 29. These include landscape and portrait images. We applied the 1080p size limit, reset history between images and scored against annotated opacity with an 18-pixel outline radius. This test has no movement.

| Mask | Outline | Whole frame | Excess | Missing |
| --- | ---: | ---: | ---: | ---: |
| HD 640 | 6.861 | 1.657 | 0.917 | 0.606 |
| HD 640 + pyramid | 6.770 | 1.640 | 0.915 | 0.577 |
| Gentle HD + pyramid | 6.767 | 1.511 | 0.742 | 0.640 |
| Joint Lean | 8.123 | 1.601 | 0.353 | 2.067 |
| XL 896 × 512 | 8.639 | 2.090 | 0.030 | 5.533 |
| XL 896 × 512 + pyramid | 8.485 | 2.077 | 0.026 | 5.545 |
| XL 1024 | 6.304 | 0.838 | 0.019 | 1.205 |
| XL 1280 | 5.208 | 0.793 | 0.010 | 1.381 |

HD with the pyramid improved all four averages slightly over HD alone. Full XL still had the lowest whole-frame and outline errors here. The XL variants at 896 × 512 did well on the selected webcam patches but missed much more foreground on the portraits. The spot checks alone would have picked a poor general-purpose model.

## Joint training on webcam recordings and motion clips

[Joint training and validation](joint.md) used 376 frames across 39 clips for training and 80 frames for model selection. RVM predictions supplied lower-weight targets on the eight webcam training clips. The other 31 clips used annotated, composited video. The Small encoder stayed frozen. The decoder and temporal correction were optimized together so later errors could update earlier predictions.

Three runs used 96 steps each. Joint HD penalized retained background heavily. Gentle HD used a slower update and a smaller penalty. Joint Lean began with the smaller decoder. All retained the original FP16 decoder storage. The [24 validation comparisons](joint-results.csv) include changes to the decoder alone and to the recurrent correction alone.

Joint HD lowered excess opacity on the 22 scenes from 2.23 to 1.45 points. Missing foreground rose from 4.32 to 6.63. Gentle HD paired with the new pyramid recovered part of the lost detail. Joint Lean reduced sampled flicker on validation but scored worse on unseen webcam patches. Further work should use longer recordings with independently labeled accessories and a penalty for persistent holes.

## Blur and full processing cost

The [isolated compositor study](blur15.md) compared shader variants using the same captured masks. On 50 confirmation pairs, bypassing color guidance and unnecessary color conversions at saturated opacity saved 16% to 30% across five strengths. There was no observed change in 8-bit RGB for this pair of optimizations on those frames. Fractional edges keep the original guidance and blur exclusion. This is the only production change to rendering.

The [worker measurements](measurements/worker15.csv) use the actual protected camera worker with clones of one 1080p webcam frame and synchronized batches of eight. Each trial discards two warmup batches, then measures at least five batches and at least 1.05 seconds per strength. The table gives median milliseconds per frame. Round B reverses A. It includes transfer, segmentation, temporal correction, blur and compositing. There is no encoder or receiver. The worker's benchmark mode disables shader specialization during playback.

| Mask | Low A | Low B | Very high A | Very high B |
| --- | ---: | ---: | ---: | ---: |
| HD 640, beta 14 | 18.35 | 14.19 | 18.68 | 14.17 |
| HD 640 | 14.63 | 14.40 | 16.77 | 16.96 |
| HD 640 + pyramid | 14.76 | 14.26 | 15.01 | 14.16 |
| HD 640 + original cascade | 14.28 | 14.72 | 14.76 | 16.40 |
| Gentle HD + pyramid | 16.04 | 14.03 | 21.39 | 14.12 |
| Joint Lean | 13.63 | 12.67 | 14.40 | 12.79 |
| XL 896 × 544 | 19.07 | 17.86 | 19.34 | 17.83 |
| XL 896 × 544 + pyramid | 19.49 | 19.27 | 19.94 | 18.75 |
| XL 1280 | 29.93 | 31.16 | 29.32 | 30.05 |
| Joint HD | 13.91 | 13.93 | 14.06 | 14.07 |

The pyramid with HD took about 14 to 15 ms per frame, leaving substantially more time in a 33.33 ms budget than XL 1280. The complete worker showed enough variation to reverse the compositor ordering between rounds. Isolating the blur removes much of that variation. No consistent end-to-end frame rate increase follows from the isolated result.

We added [two more worker rounds](measurements/workerXL15.csv) to compare smaller input grids for the XL model under the same protocol. These rounds ran after the codec tests.

| Mask | Low A | Low B | Very high A | Very high B |
| --- | ---: | ---: | ---: | ---: |
| HD 640 + pyramid | 14.13 | 13.57 | 13.78 | 14.09 |
| XL 896 × 512 | 19.77 | 16.02 | 18.68 | 17.27 |
| XL 896 × 512 + pyramid | 18.09 | 16.79 | 18.77 | 19.20 |
| XL 1024 | 22.98 | 21.02 | 22.66 | 21.33 |
| XL 1024 + pyramid | 27.57 | 22.48 | 23.30 | 22.99 |
| XL 1280 | 32.66 | 28.26 | 28.27 | 28.00 |

With Low blur the HD pyramid used about half the time of full XL. XL 1024 with the pyramid saved 5.1 to 5.8 ms against full XL in the same rounds. It still took 22.5 to 27.6 ms before encoding. The 90th percentile batch cost reached 32.9 ms in round A. The worker can finish a batch inside the frame budget while the complete call still drops frames.

## Verification

The release passed 325 Node tests. Browser checks covered background effects on desktop and an emulated Pixel 7, an automatic local call, and 12 shader comparisons between WebGL and WebGPU. The largest mean channel difference around the test edge was about 0.000451 on the 8-bit scale. The shipped WebGL shader also matched the tested `exact+solid` variant after ignoring comments, whitespace and subtraction of zero. See the [image checks](blur15.md) for the comparison with beta 14.

## Reproduction

Use the [benchmark environment](README.md#reproduce). From the meet directory, set `HD` to the private cache root and `LAB` to a new directory under it. Set `DEEP`, `DISTILL_ROOT`, `XL_WEIGHTS` and the Edge and Playwright paths as in the [previous study](VIDEO.md#reproduction). The original assets and model checkpoints must be obtained separately. The blur baseline requires the beta 14 commit in local Git history. None of the scripts read a live meeting.

1. Prepare the [webcam data](webcam.md#reproduction) under `LAB/data` and run the [joint training](joint.md#reproduction). The older video inputs under `HD` are `next-data/video`, `time/new`, `round13/holdout` and `round14/real/blind`. Keep private data outside the website.
2. Run [pyramid15.py](pyramid15.py) with Python, CPU PyTorch, Pillow and NumPy. This fits all four heads. Run [clips15.py](clips15.py) to assemble the first eight frames from each of 22 clips in a private index. The output uses the original ordering within each of the four source groups.
3. Run the suites below. [round15.py](round15.py) collects saved logs under `LAB`. For other combinations, use the case names, trial order, row filters and durations in the CSV files. Run timing tests serially.

~~~powershell
python -B benchmarks/hd/pyramid15.py
python -B benchmarks/hd/clips15.py
$env:SUITE = 'video'
$env:OUTPUT = 'bitmap'
$env:DIRECT_FIXTURES = '1'
$env:BATCH_VIDEO = '1'
$env:RUNS = '1'
$env:CLIPS15 = '1'
$env:FIXTURES_ROOT = $env:HD
$env:CASES = 'v640_deep_streamHold,v640_deep_streamHold~protect~cascade,v640_jointLean_jointLeanHold,v1280_xl_streamHold'
npm run --silent bench:hd | Tee-Object "$env:LAB/setA.log"

$env:CLIPS15 = '0'
$env:PROBES15 = '1'
$env:FIXTURES_ROOT = "$env:LAB/data/hd"
$env:PHOTO_ROWS = ($(foreach ($clip in 6,12,13,14) {
  foreach ($frame in 0..7) { 200000 + 1000 * $clip + $frame }
}) -join ',')
$env:CASES = 'v640_deep_streamHold,v640_joint_jointHold,v640_deep_streamHold~protect~cascade,v1280_xl_streamHold'
npm run --silent bench:hd | Tee-Object "$env:LAB/probesHD.log"

$env:PROBES15 = '0'
$env:PHOTO_ROWS = ''
$env:SUITE = 'burst'
$env:RUNS = '2'
$env:HD_OUTPUT = '1'
$env:DURATION_MS = '1050'
$env:CASES = 'v640_deep_streamHold~stock~single~base,v640_deep_streamHold~stock~single~exact+solid,v640_deep_streamHold~protect~cascade~exact+solid'
npm run --silent bench:hd | Tee-Object "$env:LAB/worker.log"

$env:TEST_CAMERA = "$env:LAB/data/meeting.y4m"
$env:SUITE = 'call'
$env:RUNS = '1'
$env:DURATION_MS = '14000'
$env:PIN_OUTPUT15 = '1'
npm run --silent bench:hd | Tee-Object "$env:LAB/locked.log"
python -B benchmarks/hd/round15.py
~~~

Suffixes select the head, the number of passes and the compositor in that order. `stock` uses the existing detail correction. `protect` selects the three-ring fit with extra background weighting. `cascade` inserts the intermediate grid. `base` selects the beta 14 compositor and `exact+solid` selects the optimized one. The [trial renderer](trial15.mjs) applies these changes in memory.

Use `PREFER_H264=1` with `PIN_OUTPUT15=1` and `DURATION_MS=20000` for the H.264 series. Clear `PREFER_H264` for VP8. Use `PIN_OUTPUT15=0` for normal adaptation, `STRENGTH15=very-high` for trial D and `SUITE=mask` with `HD_OUTPUT=1`, `FIXTURES_ROOT` set to the `independent` folder of `HD` and `PHOTO_ROWS` set to rows 12 through 29 for the still-image comparison. For the screening runs use the first 12 frames from each original clip or the first eight from each webcam clip. Video replays clear history at clip boundaries and use source timestamps independent of decoding time. The app does not contain the benchmark override that holds resolution fixed.
