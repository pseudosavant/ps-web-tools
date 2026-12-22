# Motion compensation between XL frames

This [lab transform](flow18.mjs) runs one packed XL graph. It tests whether skipping an occasional prediction can reduce total processing time while tracking a moving person. It uses the current camera picture on every frame. Only opacity comes from an earlier image. The camera settings, model package, and public renderer are unchanged.

| Flag | Schedule within a continuous sequence |
| --- | --- |
| `flowHalf18` | One fresh XL matte, then one predicted matte |
| `flowThird18` | Two fresh XL mattes, then one predicted matte |
| `flowQuarter18` | Three fresh XL mattes, then one predicted matte |
| `flowAdaptive18` | Same opportunities as `flowHalf18`. A GPU motion check can require fresh XL on each opportunity. |
| `flowProbe18` | Same adaptive policy, with counts in the untimed video replay only |
| `flowDelay18` | Two full frames, then at most one prediction after each full frame if the previous motion score is ready and low |
| `flowDelaySafe18` | Same delayed rule with both motion thresholds halved |

Each period includes at most one predicted output. A reset, a new camera size, a non-increasing timestamp or a gap of 80 ms or more starts another period with a fresh XL matte. The [mask replay](wg-lab.mjs) uses source timestamps. The worker uses its normal elapsed clock. Different camera and worker schedules can therefore produce different proportions of predictions.

## Backward matching

Motion vectors go from current coordinates to the preceding XL matte, measured in model pixels. The two original history textures alternate only on scheduled XL frames. The renderer overwrites the predicted slot on the next frame. Neither the motion estimator nor the XL history filter reads a predicted matte. The age limit for the latter is 125 ms measured between XL references. Its original scene change check still applies.

1. At 16-pixel spacing, measure the center twice and four axial neighbors six pixels away. Compare 2 × 2 RGB averages with clipped absolute differences. Search offsets up to 32 pixels in steps of eight. Refine the winner by up to four pixels. The cost includes a small penalty for longer displacements.
2. At four-pixel spacing, compare zero motion and the four closest coarse vectors independently. Search around the winning vector at two-pixel and one-pixel steps. Use individual RGB samples and a two-pixel neighborhood. Both search levels return early if the unchanged patch already fits closely.
3. At each model pixel, consider zero displacement and the four closest fine estimates. Combine candidate opacities using distance from block center, block cost and current RGB agreement. Drop candidates outside the image. Poor matches fade toward zero foreground. The blur or replacement receives the current picture. Camera history never supplies output color.
4. If the [nine-probe scene check](../../longpipe-history-wg.js) fails on a fixed prediction slot, the foreground is zero for that slot. The next output runs XL. This can briefly blur the entire person. An adaptive run can replace that slot with a fresh XL result immediately.

The two RGBA16F vector grids add 510 KiB at 1280 × 768. That is allocated texel storage before padding. It does not measure physical memory traffic. The maximum per-axis displacement is 39 model pixels. Newly entering objects and similarly colored surfaces remain ambiguous. The estimator has no way to infer the identity of an unseen person.

## Adaptive trial

The [adaptive variant](flow18-adaptive.mjs) uses one 256-lane workgroup to compare 1,024 RGB probes with the previous XL key. It selects a fresh XL pass if any of these conditions holds.

- At least 26 probes have an absolute channel difference above 0.12.
- At least eight probes have a difference above 0.08 and previous opacity between 0.05 and 0.95.
- The nine-probe scene sum exceeds 1.4.

The chosen thresholds are initial engineering values. A motion test based on sampled color can miss a fast, small hand or respond to a change in lighting.

The host records the static XL launch dimensions once during setup. The gate writes indirect draw and dispatch sizes on the GPU. It sets one of the two paths to zero work. There is no readback or additional CPU wait. The browser still has to validate and schedule the indirect commands. On the next frame the scheduled XL pass is unconditional. A replacement XL output in an otherwise predicted slot also leaves the regular history sequence unchanged.

## Using the previous score

The [delayed policy](flow18-delay.mjs) removes all indirect dispatches. It measures the same probes between consecutive XL keys, which can be two displayed frames apart. A score at or above 208 vetoes a prediction. The score is the larger of eight times the changed-probe count and 26 times the moving-edge count. A scene cut forces the maximum. The stricter variant uses 104, corresponding to 13 changed probes or four moving edges.

Each measurement copies one four-byte word. The low half contains the score plus one so an uninitialized zero cannot pass. The high half is a sequence tag. Neither color, pixel coordinates nor a matte leave the GPU for this check. Only the immediately following image can consume that score. The worker never waits for a mapping. If the result is late, invalid or unavailable, it runs full XL. Three staging buffers bound outstanding work. A reset, gap, non-increasing clock or resize restarts the two-frame warmup. A late callback cannot fill a new request even if timestamps repeat.

The highest prediction rate is one in two after warmup. Motion starting just after a quiet key can still land in a prediction slot. The current-frame color and scene guards remain active on that slot, including full background protection on a detected cut. The following frame always runs XL.

Untimed replay waits for the preceding score to make decisions reproducible. It throws on a rejected or corrupt mapping. The decision marker distinguishes ineligible frames, motion vetoes and actual predictions. Here `flowEligible18` counts frames with a valid previous result. Compare `flowWarped18 / flowFrames18` across policies because the opportunities differ. In a paced call the existing `keyPercent` diagnostic reports actual XL usage. A tight burst can return to the worker before a score is available, so its XL percentage and cost can differ markedly from a call.

## Running the comparison

Use the [XL benchmark setup](xl18.md#video-worker-and-call-runs) and private fixtures. From the meet directory, run the following tests in Node.

~~~powershell
node --test benchmarks/hd/flow18.test.mjs
$env:SOURCE18 = '17'
~~~

The tests use mock compute and render commands. They verify source transformations, texture lifetimes, cadence, time and size changes, and both sides of the adaptive command selection. A real browser run is still required to validate shader compilation and quality.

For a fixed graph and shape, use `v1280_xl_streamHold~~~~xlWide18` as the control. Append exactly one flag from the table, for example `v1280_xl_streamHold~~~~xlWide18+flowHalf18`. Use one schedule per video replay. Keep any XL kernel changes identical on both sides. Compare label error, new foreground loss, residual opacity, fast edges and flicker. For throughput run `STUDY18=speed` and `MOVE18=1` with the burst suite. Repeat the call suite separately with the same recorded camera, blur strength and receiver resolution. These trials do not support the GPU profiler, additional staged correction, or alternative input paths.

A fixed schedule's nominal rate assumes a long, uninterrupted stream. For example, an eight-frame replay produces two prediction slots in `flowThird18`. The adaptive schedule can run XL on every frame. The nominal opportunity rate alone cannot establish an inference count.

Use `xlWide18+flowProbe18` in the video suite to measure this rate. The replay already reads a mask for each frame. The compositor marks the first pixel's green and blue bytes with the GPU decision. Scores use the unmodified red channel. A missing marker fails the run. `flowFrames18` counts all replay frames, `flowEligible18` counts opportunities, and `flowWarped18` counts actual skips. Subtract skips from opportunities to find how often the motion check required XL. The adaptive rate in a live call can differ from the labeled replay.
