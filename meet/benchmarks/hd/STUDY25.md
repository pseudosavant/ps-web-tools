# Room to Meet 0.7.0 camera tests

The baseline was [0.6.0](https://github.com/pseudosavant/ps-web-tools/tree/e71daaf/meet). Testing used Edge 159.0.4402.78 on a Windows Ryzen 5 5500U laptop with integrated Radeon graphics. The inputs were generated charts, a recorded camera sequence and on-device detector traces.

## Color and white balance

Both color controls start enabled. Missing settings use the new defaults. Version 0.6.0 omitted unchecked values, so it is impossible to distinguish an earlier unchecked setting from one that was never set. The new version records both on and off. Grain reduction stays opt-in.

Without a background, desktop adjustments now have their own 1080p ceiling. Mobile starts at 720p. Both allow up to 30 fps. The outgoing limits and the existing performance controls still apply. The app skips segmentation entirely. If image adjustments cannot run, plain camera video remains available with backgrounds off. Blur and replacement continue to block unprocessed frames.

The WebGPU renderer usually combines video conversion and color correction into one pass for an unscaled camera frame with no grain or background. It rounds to the same 8-bit values as before. The two samples per second used for metering keep the original path. Rotation, cropping, unsupported imports and validation errors retain a fallback. A stable color correction no longer needs repeated uniform uploads.

- Four generated 1080p I420 frames with fixed gains matched exactly across 8,294,400 pixels. At 30 fps, skipping one full-size RGBA write and read on 28 frames avoids about 443 MiB per second of logical texture traffic. That estimate excludes caching. We did not measure memory bus traffic, battery use or a reduction in allocated texture size.
- Median time per frame fell from 1.91 to 1.46 ms, about 24%. The new path won 23 of 24 alternating pairs of eight frames. This measures the renderer alone, with a GPU completion wait per batch and metering disabled.
- For 256 small input images tested with contrast, balance and both, all 768 sets of gains and offsets matched exactly. Histogram memory is reused. Meter timings varied around 32 to 47 microseconds per sample across the two trials. There was no consistent CPU timing advantage.

## Grain reduction

[Filter sweeps and final comparisons](measurements/grain25.csv)

We screened 26 variations on 1080p synthetic charts and repeated the final comparison on WebGL 2 and WebGPU. A projected brightness difference now guides the choice between horizontal and vertical smoothing. The filter samples slightly farther from the center. It retains the full-color edge check. It still uses four neighboring bilinear samples, one frame and no additional GPU pass.

| Test | 0.6.0 | 0.7.0 |
| --- | ---: | ---: |
| Moderate noise, flat area jitter | 4.281 | 4.104 |
| Strong noise, flat area jitter | 6.376 | 6.096 |
| Moderate noise, hard edge error | 3.040 | 2.913 |
| Strong noise, hard edge error | 4.611 | 4.426 |
| Moderate noise, retained texture contrast | 0.910 | 0.915 |
| Strong noise, retained texture contrast | 0.832 | 0.826 |

Jitter is RMS change between frames. Error is RMS distance from the clean reference. Both are in 8-bit code values. The selected filter reduced jitter by 4.1% and 4.4%. The more aggressive lean variant brought strong-noise jitter to 5.58 but retained only 0.69 of texture contrast. Neither selected shader changed the clean test chart, partially transparent pixels or the replacement region of the chart. Each quality test used 24 frames.

WebGPU medians were 4.79 to 4.81 ms under moderate noise and 4.61 ms for both versions under strong noise. The revised filter won 5 of 12 timing pairs in each test. WebGL won 6 of 12 in each test. A second experiment applied the grain shader directly to the imported video. It won just 8 of 24 pairs. We kept that experiment out of the release. The filter has a quality improvement without a demonstrated speedup.

## Framing

[Replayed traces](measurements/follow25.csv)

A square tile displaying a 16:9 camera can pan across 43.75% of the input width. The previous speed cap could take 7.67 seconds to travel that distance. The new glide takes 1.15 to 1.65 seconds depending on distance. A quintic curve starts and finishes with zero speed and acceleration. Longer moves have a higher peak speed. The detector rechecks large moves every 200 ms while in motion.

A normal move still needs 1.2 seconds of consistent observations. For a face completely outside the crop, three observations spanning 0.8 seconds can start the correction. Time before the first observation depends on the idle detector cadence and incoming frames. No new face data leaves the viewing device.

On 14 solo traces, average eye offset improved from 5.90% to 5.64% of tile width. Time moving fell from 1.48 to 0.93 seconds per ten seconds. The new policy traveled farther and had one reversal compared with zero before. Neither policy activated on the 196 group scenarios. Separate tests covered both extremes, returning across the full frame, a clipped cheek, a short lean and lost tracking.

## Local playback

[Individual playback runs](measurements/camera25.csv)

Two local Edge endpoints shared this GPU. The sender used a recorded 1080p30 camera, hardware H.264 and no background. The harness staged the same alternate hardware profile for consistency. The app itself still waits for evidence before changing profiles. Each run measured four 2.5 second playback windows. The sender interval also includes the profile change.

| Scenario | Displayed fps per run | Worker 95th percentile in ms |
| --- | --- | --- |
| 0.6.0 WebGL color | 29.18, 26.68 | 19.1, 21.0 |
| 0.6.0 WebGPU color | 29.77, 28.28 | 1.6, 1.6 |
| 0.7.0 WebGPU color | 29.88, 29.88 | 1.6, 1.7 |
| 0.6.0 WebGPU color and grain | 29.49, 29.98, 30.08 | 1.6, 1.5, 1.6 |
| 0.7.0 WebGPU color and grain | 25.28, 29.88, 29.47 | 1.6, 1.6, 1.6 |

All 12 runs delivered 1920 × 1080 throughout the measured windows. The grain run at 25.28 displayed fps sent 29.96 fps and dropped 47 frames at playback. Small excursions above 30 in short measurement intervals reflect counter timing. The cap remains 30. The standalone color path now prefers WebGPU on supported desktops to avoid the long worker delays seen with WebGL. The two adjusted color runs used 1.37 and 1.45 CPU cores across both endpoints, compared with 1.33 and 1.30 on the original WebGPU path. The GPU pass reduction did not establish a CPU or battery improvement. A control run without adjustments was outside this comparison.

## Repeating the checks

Use the [local test setup](../../README.md) in the meeting directory. The control shaders require commit `e71daaf` in local Git history. Each study uses its own environment.

- Run `node benchmarks/hd/color25.mjs` for color compatibility, draw counts and paired rendering times. Add `--grain` for the rejected direct grain experiment.
- Set `HEIGHT21=1080` and `PROFILES21=stock,baseline25,axisGuard` for `node benchmarks/hd/noise21.mjs`. Use `GRAIN23=3.5` and then `5.5`. The selected rows compare the release shader under the harness name axisGuard. For the screen of candidates, use the names in the filter CSV with `--quality` and `API21=webgpu`.
- Set `TEST_CAMERA` to a local 1080p30 I420 Y4M recording. Set `WINDOWS19=1`, `WINDOW19_MS=2500`, `DECODER22=1`, `HEIGHT19=1080`, and `RECEIVER19=adaptive`. Run `node benchmarks/hd/call21.mjs release+hardware+seed2200+image25+color24`. Append `+noise` to include grain, `+before25` to load the previous camera shaders and meter, or `+gl+before25` for the WebGL control.
- Use `node benchmarks/hd/framing21-score.mjs --json` with `HD` pointing to the round 20 traces. Compare the current policy with [the previous trace replay](measurements/follow24.csv). The geometric cases run with `npm test`. No private footage or detector traces are committed.
