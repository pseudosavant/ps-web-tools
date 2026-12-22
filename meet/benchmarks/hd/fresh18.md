# Receiver pacing and frame freshness

The [receiver probe](fresh18.mjs) adds an optional `fresh18` field to the [call runner](run.mjs). It uses the fake camera recording and runs only in the local research harness. It makes no capture requests and never exports frame pixels. Leave `FRESH18` unset to disable it.

## Procedure

Use the [beta 17 setup](STUDY17.md#reproduction) and run from the meet directory. Keep recordings outside the project. Use an existing original clip and a new path for the marked copy. The [marker generator](fresh18.py) requires a progressive 1920 × 1080 Y4M file at 30 fps with 8-bit planar 4:2:0 color, no frame parameters and between 60 and 512 frames. The ten-second recording uses about 933 MB per copy.

~~~powershell
python -B benchmarks/hd/fresh18.py "$env:LAB/meeting.y4m" "$env:LAB/marked.y4m"
node --test benchmarks/hd/fresh18.test.mjs
$env:SUITE = 'call'
$env:TEST_CAMERA = "$env:LAB/meeting.y4m"
$env:FRESH18 = 'pace'
$env:RUNS = '2'
$env:DURATION_MS = '120000'
$env:HD_OUTPUT = '1'
$env:PIN_OUTPUT15 = '1'
$env:CASES = 'v448_small_streamHold~stock~single~~shipped,v640_deep_streamHold~stock~single~~motion+stage'
npm run --silent bench:hd
~~~

Repeat with `TEST_CAMERA` pointing to the marked copy. Run `pace` first, then `marker`. Include a `raw` call with the marked copy as a reference for the fake camera and decoder. For 720p set `HD_OUTPUT` and `PIN_OUTPUT15` to `0`. The `raw` control always uses 1080p. Check the selected codec and actual resolutions.

- **Pace** records receiver callback times, video size and playback counters. It never reads pixels. Compare with the probe disabled on the same original recording to check instrumentation cost.
- **Pace on marked video** isolates the cost of changing the picture. The strip can change segmentation, compressibility and bitrate allocation.
- **Marker on the same marked video** also reads one thin strip at the receiver. Comparing these two marked runs checks the impact of GPU synchronization and readback. Use the original recording for the main speed and quality comparisons.

For the marker mode, `FRESH18_EVERY` defaults to 1. Set it to a value from 2 to 15 to reduce sampling. Analyze drift with this mode, since it omits frames deliberately. Set `FRESH18_WINDOW_MS` from 1000 to 60000 to change the default ten-second reporting interval.

## Redraw cadence

A separate control with `CLOCK18=1` and `FRESH18=pace` also runs a receiver animation callback. This records the browser redraw cadence in `rafHz` and its interval percentiles in milliseconds. `hiddenTicks` counts callbacks in a hidden document. Browser redraws and video presentation callbacks are independent of the number of frames reported as played. This opt-in observer can itself change composition scheduling. Use the same observer for both sides of a comparison.

## Reading the results

The probe starts and ends with the existing receiver counter snapshots. `all` covers the whole timed interval. `windows` partitions the same interval using the actual elapsed time between samples. A short final remainder under one tenth of a window or one second, whichever is smaller, joins the preceding window. An interval crossing a boundary counts in the later window.

| Field | Interpretation |
| --- | --- |
| displayed, dropped | Frames per second from playback counters, and the change in the dropped frame counter |
| callbacks, missedCallbacks | Receiver callbacks and skipped presentation indices between callbacks |
| sizes | Number of callbacks at each reported width and height |
| gap95, longestMs, stalls | 95th percentile and longest callback display gap in milliseconds, and count of gaps of at least 100 ms |
| reads, invalid | Marker attempts and rejected readings |
| read50, read95 | Local milliseconds spent inside synchronous readback and decoding |
| repeats, observed, observedFps | Repeated IDs, distinct frame observations and their rate per second |
| unobserved | Source IDs between consecutive valid samples that the probe did not see |
| wraps, resets | Normal replay loops and ambiguous transitions that restart timing |
| phase50, phase95 | Median and 95th percentile of timing relative to the nominal camera cadence, in milliseconds |
| driftMs | Change from the first to the last quarter of valid observations, comparing median timing in milliseconds |

The marker replaces the top 72 source rows. Its fifteen 128-pixel cells carry fixed dark and light ends, nine Gray-coded ID bits and four parity bits. The receiver samples green near the center of each cell, tests contrast and rejects ambiguous levels, parity failures and invalid IDs. [Static tests](fresh18.test.mjs) cover blur, single-cell corruption, wraps, sparse reads, stalls and warmup removal. Multiple corrupted cells can still produce a valid code.

For a ten-second loop, the advance from ID 299 to 1 is two frames. The receiver subtracts the nominal elapsed time of these advances at 30 fps from the change in expected display time. A positive drift means playback fell behind this nominal clock. A gap or apparent advance of half a loop or more is ambiguous. The probe restarts the timing reference and omits that transition from the observed count. It withholds drift after any reset, fewer than 20 valid observations or more than 10% invalid reads. Compare drift with a raw reference. The fake source itself may run fast or slow. This measure cannot determine absolute camera-to-display latency.

The browser may skip a callback or present another frame before the pixel read. Marker changes therefore count distinct frames the callback observed. Missing IDs can come from any stage, including the probe. A repeated ID does not by itself prove encoder duplication. Compare callback coverage, playback counters, unobserved IDs and probe overhead before interpreting freshness.
