# Sender pacing and work queues

[queue18.mjs](queue18.mjs) instruments in-memory copies of the sender and worker in the [local call runner](run.mjs). It requires a recorded fake camera, the direct processor path and the standard beta 17 delivery code as its starting point. It adds no camera requests or external endpoints. Timing records contain numbers and browser quality limitation codes. No image leaves the existing protected pipeline.

## Reproduce

Follow the [beta 17 setup](STUDY17.md#reproduction). Run from the meet directory. Keep models and camera files outside the project. Use the original recording for the main comparison.

~~~powershell
node --test benchmarks/hd/queue18.test.mjs
$env:SUITE = 'call'
$env:TEST_CAMERA = "$env:LAB/meeting.y4m"
$env:OUTPUT = 'bitmap'
$env:HD_OUTPUT = '1'
$env:PIN_OUTPUT15 = '1'
$env:FRESH18 = 'pace'
$env:RUNS = '2'
$env:DURATION_MS = '120000'
$env:CASES = 'v640_deep_streamHold~stock~single~~motion+stage+qTrace18,v640_deep_streamHold~stock~single~~motion+stage+qTrace18+qGate18'
npm run --silent bench:hd
~~~

The second run reverses the cases. Hold codec, blur, output size and camera constant. For 720p set `HD_OUTPUT` and `PIN_OUTPUT15` to `0`. Check the receiver resolution and codec in every row. Repeat the pair without `+qTrace18` to measure tracing overhead. Run the final comparison with both probes off and use [receiver pacing and freshness](fresh18.md) in separate trials to check for duplicate frames or drift.

## Variants

Add one option to a matching control first. The options work independently of tracing. Keep the standard delivery path and camera ingestion.

| Flag | Experiment |
| --- | --- |
| `qTrace18` | Collect the `queue18` sender report below. Timing uses a few extra fields on existing worker messages and a low-rate local WebRTC stats poll. |
| `qGate18` | When the worker samples GPU completion, wait for its acknowledgment before reading another camera frame. The camera queue still holds one frame. Check for less stale input and watch for lost throughput from reduced overlap. |
| `qPresent18` | Present the most recent completed protected bitmap on the next animation frame. Replace and close older pending images, preserving the latest finite pressure sample. A 24 ms timer also requests presentation. Hidden pages present immediately. Check additional delay and replacement counts. |
| `qClock18` | Allow half a frame of camera timestamp jitter with a bounded credit of 1.5 frames. Reset on a timestamp reversal. Watch intentional skips and check that long calls stay within the frame budget. |
| `qUpload18` | WebGL only. Try `texSubImage2D` after allocating the camera texture once per input size. The browser may still perform a conversion or copy. Compare upload and render times and check image correctness separately. |

### GPU completion policies

The control calls the renderer's completion method every fourth frame. It waits for that promise before submitting the next frame. A new GPU probe can measure earlier queued work as well as its own frame. Waiting less often may raise throughput while adding visible lag.

| Flag | Start a probe on phases | Wait on phases | Maximum submissions without a confirmed completion |
| --- | --- | --- | --- |
| Control | 0 | 1 | 4 |
| `qLater18` | 0 | 2 | 5 |
| `qTwo18` | 0, 2 | 1, 3 | 2 |
| `qTwo18+qLater18` | 0, 2 | 0, 2 | 3 |
| `qSerial18` | All | All, before rendering the next frame | 1 |
| `qSync18` | All | All, before posting the current bitmap | 1 |

These bounds count submitted camera renders after the last confirmed frame. They say nothing about the number of driver commands or the browser's video queue. The initial frame and size changes already synchronize before posting. Frame numbering restarts on a size change. Shader specialization keeps its original schedule. With measurement enabled, each steady-state probe reports elapsed work to the pressure controller. More frequent sampling can change when adaptation occurs. Use the pinned output and fixed mask controls for throughput comparisons.

`qLater18` lets exactly one additional render pass before consuming a probe. Only one completion promise can remain pending. A size change drains it early. A known failure stops output. With `qGate18` the worker sends its acknowledgment after the extra submission. `qSerial18` and `qSync18` each use a probe per frame and exclude the delayed and two-frame options. `qSync18` already waits before posting and excludes the extra gate.

## Interpreting the sender report

`reads` counts returned camera frames in the timed interval. `skipped` counts intentional timestamp skips. `discarded` is the change in the processor's optional discard counter between the first and last read. `processed` counts returned worker images, `presented` counts protected canvas submissions and `replaced` counts dropped pending images. A frame in flight at either measurement boundary can affect counts. Discard runs with nonzero `overflow`. The log holds at most 30,000 reads and stops periodic polling after 1,200 samples. `missed` counts skipped or failed periodic polls.

`timing` reports sample count, median, p95, p99 and maximum in milliseconds. Empty samples have null values. Times for nested steps overlap.

| Fields | Interpretation |
| --- | --- |
| `gate`, `reader` | Pre-read wait and time from requesting a frame through resolving the read on the main thread |
| `inputLag`, `inputGap` | Arrival time minus camera timestamp, relative to the lowest value seen, and timestamp spacing between processed inputs |
| `dispatch`, `inbox`, `outbox` | Read to worker post, worker arrival delay and return delay. The last two include transfer and scheduling, measured with each context's time origin. |
| `fence`, `priorSync`, `currentSync` | Worker time blocked on a probe and time from starting the sampled render through completion. The latter appears as `priorSync` for a prior frame or `currentSync` for `qSync18`. These times include scheduling delays. |
| `prepare`, `render`, `upload`, `bitmap` | Source preparation and synchronous renderer duration. Upload and bitmap transfer are substeps of rendering. These timings exclude deferred GPU work. |
| `roundTrip`, `processedGap` | Worker post to protected image return and intervals between returns |
| `waitShow`, `draw`, `presentGap` | Wait after return, canvas submission including any manual capture request and spacing between submissions |
| `readToShow` | Read completion through protected canvas submission. Encoding, decoding and receiver display happen later. |

`phases` groups returns by worker frame number modulo four for every policy. Check `probes` and `waits` in each group against the table. A wait can be very short if the promise already resolved. Compare `fence`, `gate`, `reader` and `outbox` on phases with frequent stalls. `worst` gives components of the six largest return gaps. A gap can include earlier main-thread work or several skipped reads, so the listed components may explain only part of it.

`windows` contains approximately two-second changes in local sender stats. Compare `outputs` and gaps of at least 100 ms (`stalls`) with the protected track's `sourceFps` if exposed, `encodedFps`, `sentFps`, average `encodeMs` per frame, average `packetMs` of send delay per packet and the reported `limitation`. Exclude short final windows when comparing rates. `shortfall` is the number of canvas submissions minus frames encoded. It includes coalescing, intentional drops and counter timing differences. WebRTC does not expose an exact encoder queue depth in these counters. Interpret persistent shortfalls alongside sender, decoder and receiver playback totals.
