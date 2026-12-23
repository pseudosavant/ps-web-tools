# Moving edges with the two existing XL masks

December 22, 2026 · Edge 159.0.4402.55 · Ryzen 5 5500U with integrated Radeon graphics

## What changed

The [0.3.0 control](motion20.md#lightweight-webgpu-variants) advances a moving edge by 30% of the recent opacity change when the color also changed. Near the beginning of a transition, a missed hand or shoulder can still be well behind the true contour. Near the end, advancing by the same amount can overshoot. A stronger lead on its own also increased flicker.

The [two candidates](mask22-shaders.mjs) use the remaining distance to the endpoint. For rising opacity that distance is one minus the guided opacity. For falling opacity it is the guided opacity itself.

* **trim60** ramps the lead from 25% to 85% as the remaining distance grows from 0.08 to 0.70. It limits the opacity change before scaling to ±0.21.
* **trim80** uses 25% to 105% with a tighter limit of ±0.16.
* Both retain the original color evidence. In quiet areas, they oppose up to 40% of small changes. After that adjustment, opacity within 0.22 of either endpoint moves partway toward it. The pull has a smooth falloff and peaks at 83% of the remaining distance near the endpoint.

All of the arithmetic runs in the final composite shader. The two existing samples supply the current and previous opacity and color. No new textures, model passes or history writes are needed. Both methods leave exact opacity endpoints and frames without valid history alone. The adjustment never returns to the next prediction.

## Evaluation

The [source and usage limits](real-motion.md#data-and-separation) apply. All material stayed in local research storage. We trained no weights. The clips show real moving subjects on composited backgrounds. Earlier experiments used all these clips, so the split measures sensitivity to this particular search. Generalization to unseen subjects and long live calls remains uncertain.

The [screening step](mask22-sweep.py) used 805,749 sampled pixel pairs from clips 111, 115, 139, 154 and 156 at the wider grid. We sampled every nineteenth output position, varying the offset each frame. A point was eligible when either the current or previous guided opacity was fractional. The screen compared 397 settings plus a control, including direction, color and opacity gates, bounded extrapolation, sharpening and endpoint adjustments. The sampled fields were quantized to bytes. The screen ranks possible formulas, so all reported scores below come from the full shader replay.

The [browser replay](mask22.mjs) runs the packed XL model, history and guided upsampling from commit `44825d3`. Each frame carries the control and two candidate opacities in separate output channels. All three have the same input, timestamp at 30 fps, history and labels. The [scorer](mask22-summary.mjs) uses all 1920 × 1080 pixels over 48 consecutive frames per clip. Two grids each covered 576 frames. Six clips were excluded from the search, specifically 112, 114, 127, 137, 141 and 144. Clip 13 is a separate two-person stress test.

Scores are opacity error in points out of 100. Lower is better. The [metric implementation](video.js) pools motion pixels near the current or previous contour where the reference changed by at least 64 of 255. Entry counts missing opacity on a rise. Trail counts excess opacity on a fall. Flicker measures changes in residual error where the reference changed by at most two. Frame-wide, contour and flicker scores give each clip equal weight. The label readbacks and scoring are excluded from throughput testing.

## Results

The [complete scores](measurements/mask22.csv) include each clip, both splits and both grids. The control matches [the earlier Hold30 replay](measurements/motion20-gpu.csv) within 0.0001 points on all six reported measurements.

| XL width | Method | Full frame | Contour | Motion | Entry | Trail | Flicker |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1280 | Hold30 | 2.448 | 15.279 | 22.349 | 13.683 | 19.088 | 1.471 |
| 1280 | trim60 | 2.443 | 15.197 | 22.103 | 13.383 | 18.831 | 1.455 |
| 1280 | trim80 | 2.443 | 15.197 | 22.039 | 13.447 | 18.854 | 1.461 |
| 1024 | Hold30 | 2.431 | 16.252 | 23.214 | 17.110 | 17.476 | 1.666 |
| 1024 | trim60 | 2.424 | 16.132 | 23.007 | 16.800 | 17.248 | 1.648 |
| 1024 | trim80 | 2.424 | 16.133 | 22.957 | 16.862 | 17.273 | 1.654 |

**Prefer trim60 for reducing lag and flicker.** Across the eleven clips, it lowered moving-edge error by 0.9% to 1.1%, trails by 1.3% and flicker by roughly 1.1% on both grids. trim80 gave slightly lower motion error. It left a little more lag and flicker. These are small changes relative to the shipped adjustment.

| Check | XL width | Motion before → after trim60 | Trail before → after trim60 | Flicker before → after trim60 |
| --- | ---: | ---: | ---: | ---: |
| Six clips excluded from search | 1280 | 23.311 → 23.031 | 20.620 → 20.367 | 1.224 → 1.212 |
| Six clips excluded from search | 1024 | 23.549 → 23.305 | 19.721 → 19.488 | 1.416 → 1.402 |
| Two people | 1280 | 13.331 → 13.154 | 11.662 → 11.510 | 2.212 → 2.188 |
| Two people | 1024 | 14.609 → 14.427 | 14.332 → 14.142 | 2.720 → 2.693 |

[Leaving out one clip at a time](measurements/mask22-sensitivity.csv) preserved the aggregate improvement for all six measurements on both grids. Individual results varied. On clip 114 motion error increased by 0.54 points at 1280 and 0.68 at 1024. Trails rose by 0.18 points on that clip at 1024. The other ten clips showed equal or lower trailing error. When giving each of the six excluded clips equal weight, motion error was effectively unchanged on the smaller grid at 32.382 → 32.384. The small people missed by XL in clips 137 and 141 stayed missing. A local correction cannot recover a missing subject.

## Rendering cost

The [timing runner](mask22-time.mjs) reuses [the previous alternating benchmark](gpu21.mjs). Each test loops eight 1080p I420 frames through the full packed WebGPU effect with Low blur. It discards two warmup pairs, then alternates the order of 30 pairs of seven-frame batches. Each batch ends with GPU synchronization. The model's raw alpha output was identical on the checked inputs, as expected for a final shader adjustment.

| XL width | Method | Control ms/frame | Trial ms/frame | Faster pairs | Middle 50% of paired trial minus control, ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1280 | trim60 | 18.01 | 18.16 | 16/30 | −0.87 to +0.67 |
| 1280 | trim80 | 18.16 | 19.04 | 14/30 | −1.06 to +1.34 |
| 1024 | trim60 | 15.66 | 15.22 | 18/30 | −1.01 to +0.29 |
| 1024 | trim80 | 15.78 | 15.85 | 9/30 | −0.63 to +1.17 |

[Reported times](measurements/mask22-time.csv) are independent medians. The median percentage saved within each pair was 0.42% for trim60 at 1280 and 2.03% at 1024. Small changes in timing were within run variability. These measurements cover rendering on this device. Call throughput also depends on capture, encoding, network and playback.

## Reproduction

Use the same local fixtures as [the earlier motion study](motion20.md). Set `HD` to the private workspace containing `round18/holdout` and `round18/hard`. Point `LAB` to a new empty directory outside the repository, `TEST_CAMERA` to the local 1080p30 Y4M file, `CHROME_PATH` to the Edge executable, and `PLAYWRIGHT_PATH` to the installed Playwright package. Run in `meet/` with Node 25 and Python with NumPy. The sample and sweep commands are optional for replaying the two fixed candidates.

```powershell
node benchmarks/hd/mask22.mjs sample 1280
python benchmarks/hd/mask22-sweep.py
$env:TRIM22='1'
python benchmarks/hd/mask22-sweep.py
node benchmarks/hd/mask22.mjs all 1280 paired
node benchmarks/hd/mask22.mjs all 1024 paired
node benchmarks/hd/mask22-summary.mjs paired1280 paired1024
node benchmarks/hd/mask22-summary.mjs --sensitivity paired1280 paired1024

$env:YUV21='1'
$env:LEVEL='low'
$env:NFRAMES='8'
$env:ROUNDS='30'
$env:BATCH='7'
node --import ./benchmarks/hd/mask22-time.mjs benchmarks/hd/gpu21.mjs compare 1280,1024 trim60 trim80 | Set-Content "$env:LAB/low22.jsonl" -Encoding utf8
node benchmarks/hd/mask22-summary.mjs --times low22
```
