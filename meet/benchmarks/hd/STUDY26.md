# Room to Meet 0.8.0 camera and playback tests

## Where the missing frames went

In the [original 0.7.0 comparison](STUDY25.md), grain run 2 showed 25.28 fps. Reviewing the recorded counters separated the stages.

| Stage | Observation |
| --- | --- |
| Camera and worker | 558 inputs and 558 processed frames. Median worker round trip 1.2 ms, 95th percentile 1.6 ms |
| Sender | AMD hardware H.264 at 29.96 fps. Mean encode time 19.2 ms |
| Receiver | 300 decoded, zero RTP frame drops and zero lost packets in the measured windows |
| Video element | 300 total, 47 dropped, 253 displayed over about 10 seconds. Drops by window were 12, 14, 8 and 13 |

The sender counters cover more time than the receiver windows. The receiver used a full-size tile, two intervals at a smaller size and then full size again. The drops occurred at both sizes. Missed JavaScript callbacks did not explain them. The receiver had all the decoded frames but did not present them all. These counters cannot identify the exact scheduling decision inside Edge.

The new tests used Edge 159.0.4402.78 on a Windows Ryzen 5 5500U laptop with integrated Radeon graphics. Two isolated Edge endpoints shared the machine. A local 1920 × 1080 I420 recording supplied a repeatable camera. The sender used hardware H.264 with the same bitrate staging and profile switch as the previous study. No real room, public relay, synchronized audio, second computer or physical webcam was involved. A 30 fps limit applies throughout. Short intervals can straddle frame boundaries.

[Per-run counters](measurements/camera26.csv) and [individual playback windows](measurements/playback26.csv) include all completed trials. CPU cores represent process CPU seconds per wall second across both endpoints. GPU process CPU time is included. Package power includes other system activity. Neither measure isolates GPU execution or predicts battery life.

## Receiver and sender timing

First we tried the browser's receiver buffer target with the original camera path. A screen of 12 calls used 3 second windows. An 80 ms request had no presentation drops across 721 frames in that screen. A separate six-call comparison used four 4 second windows per call. Each call tested automatic and 80 ms twice, with order reversed across runs.

| Receiver setting | Frames dropped | Displayed fps | Median capture to display |
| --- | ---: | ---: | ---: |
| Automatic | 121 / 1,439 | 27.44 | 84 ms |
| 80 ms target | 67 / 1,444 | 28.67 | 117 ms |

The extra delay still left one 80 ms window at 25.74 fps. We kept the browser's default. The capture to display estimates come from video frame metadata and do not include the camera's physical exposure time.

The test source usually delivered frames about 30 ms apart with occasional 46 to 47 ms gaps. Both the worker and the encoder could keep up on average. We tested short minimum spacings of 30 and 33 ms. Then we tested a schedule that advances by one frame interval from the last planned time with a cap on how long to hold an early frame. Late frames go out immediately. The cap prevents a growing backlog.

| Hold cap | Average wait per frame | 95th percentile output gap | Element drops across two runs |
| --- | ---: | ---: | ---: |
| None | 0 ms | 45.9 to 46.3 ms | 40 / 721 |
| 8 ms | 5.6 ms | 38.3 to 38.5 ms | 22 / 717 |
| 12 ms | 6.4 ms | 34.9 ms | 2 / 723 |
| 16 ms | 8.3 ms | 34.7 ms | 34 / 723 |

These are screening results from different calls. The short minimum-spacing trials numbered 2 and 3 overlapped development checks and had extra scheduling stalls. They are included in the data for transparency. Trial 3 also fell back to 720p. The cap comparison is separate. We checked the 12 ms candidate again in paired trials to guard against picking a lucky run.

We tested the release clock on and off in six more calls. Each used four 4 second windows with two seconds of settling after a change. The six sequences cover all permutations of two enabled and two disabled windows. Each condition saw both tile sizes equally often.

| Paired measure | Clock off | Clock on |
| --- | ---: | ---: |
| Element drops | 38 / 1,442 (2.64%) | 16 / 1,439 (1.11%) |
| Displayed fps | 29.24 | 29.63 |
| Median of window median capture to display estimates | 86.4 ms | 88.1 ms |
| Median CPU cores | 1.394 | 1.386 |
| Median package power | 9.792 W | 9.791 W |

Drops decreased in four calls, stayed the same in one and increased in one. The change in CPU and package readings is too small to claim a resource saving. The clock only applies to standalone desktop grain reduction at 1080p or higher, with a visible page, direct camera reads and manual canvas capture. It checks a full second of source timing before enabling. It leaves even camera cadence alone and resets after interruptions. A timer can wake later than requested. The clock never adds another frame to the queue.

## Work per frame

[Shader trials](measurements/shaders26.csv) used 24 alternating pairs of eight frames with a GPU completion wait after each batch. Each pixel comparison used four generated 1080p I420 frames. These times include browser and submission costs.

* Unrolling the grain estimator loop in groups of 2, 4, 8 and 16 won 12, 10, 6 and 13 timing pairs. Replacing the estimator with constant full strength won 11 pairs and changed some channels by up to four codes. We kept the original estimator and filter.
* WebGPU now records the 64 × 36 meter readback in the frame's existing command buffer. A metered frame uses one queue submission instead of two. Metering still runs twice a second. All 9,216 sampled pixels per mode matched the old implementation. The output matched byte for byte across 8,294,400 pixels per mode with contrast and white balance, both with and without grain, on both metered and ordinary frames.
* The grain render comparison won 12 of 24 pairs with asynchronous metering and 13 without it. Color alone won 9 and 14. The benchmark forces metering whenever a buffer is available. Timing differences were too small or inconsistent to claim a rendering speedup.
* The blur path reuses its texture views and only writes motion weights when they change. This removes two texture view creations and usually one uniform write per blur frame after startup. The direct camera reader checks the reported frame rate about twice a second. Each frame still goes through the original timestamp limit.
* [Framing trials](measurements/framing26.csv) compared the actual detector on identical synthetic samples. The verifier now reads its staged image directly. This removes one 320 × 180 canvas for 16:9 video and one same-size draw per verification. Pixel checks at both input sizes matched. The combined probe and verifier won 31 and 28 of 48 pairs in two trials. Verification alone was effectively tied. Tracking thresholds and motion are unchanged.

## Longer confirmation and combined effects

Each final camera test used grain, auto contrast and auto white balance. The four playback windows lasted 6.5 seconds each.

| Run | Sent fps | Displayed fps | Element drops | Worker p95 | Submission gap p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 29.97 | 28.57 | 38 / 781 | 1.8 ms | 35.0 ms |
| 2 | 30.00 | 29.72 | 6 / 779 | 1.7 ms | 34.9 ms |
| 3 | 29.97 | 28.64 | 35 / 780 | 1.6 ms | 34.9 ms |

All 12 windows stayed at 1920 × 1080 with no RTP frame drops or packet loss. The slowest window showed 27.07 fps. The unpaced 0.7.0 grain comparison had a 46.4 ms submission gap at p95. The new schedule made frame submission more regular. Presentation still varies even with regular timing.

The shorter combination checks used four 3 second windows each. These are single runs, useful for catching regressions but too variable to rank the modes. All delivered 1080p.

| Camera path | Sent fps | Displayed fps | CPU cores | Package power |
| --- | ---: | ---: | ---: | ---: |
| Plain camera | 29.96 | 29.57 | 0.96 | 9.34 W |
| Color | 29.91 | 29.56 | 1.41 | 9.81 W |
| Color and grain, 0.7.0 | 29.90 | 29.31 | 1.40 | 9.79 W |
| Color and grain, 0.8.0 | 29.72 | 28.98 | 1.47 | 9.80 W |
| Adaptive blur, color and grain, 0.7.0 | 29.82 | 29.13 | 1.45 | 9.80 W |
| Adaptive blur, color and grain, 0.8.0 | 29.76 | 29.88 | 1.49 | 9.80 W |

The grain filter is still opt-in. Keep the receiver buffer automatic. The next useful check would separate the sender and receiver on different computers and include synchronized audio. Two local headless endpoints compete for the same hardware and have different presentation conditions from a normal call.

## Repeating the measurements

Use the [meeting test setup](../../README.md) with local Git history through `a26d427`. Run from the meeting folder. Use a fresh shell or clear the named experiment variables between cases.

* Set `GRAIN26` to `2`, `4`, `8`, `16`, `constant`, `color` or `release` for `node benchmarks/hd/color25.mjs`. Set `METER26=1` for the color and release meter cases. Run `node benchmarks/hd/framing26.mjs` for the two detector sizes.
* Set `TEST_CAMERA` to an approved local 1080p30 Y4M recording, `WINDOWS19=1`, `WINDOW19_MS=3000`, `DECODER22=1`, `HEIGHT19=1080`, `BLUR19=low` and `RECEIVER19=adaptive`. Run `node benchmarks/hd/call21.mjs release+hardware+seed2200+image25+color24+noise`. Append `+before26` to reproduce the 0.7.0 camera code. For plain camera use `RECEIVER19=raw` and `release+hardware+seed2200`. For adaptive blur omit `+image25` and append `+auto`.
* Use `PLAYOUT26=auto,auto,auto,auto` to collect receiver timing. For the buffer comparison set the four entries to the values in the playback data. Use 4000 ms windows for the paired buffer and clock tests. Set `ENERGY21=1` only on a system with compatible package energy counters.
* The spacing screen uses `PACE26=30` or `33`. Negative values `-8`, `-12` and `-16` select a hold cap. For paired clock comparisons leave `PACE26` unset and use `CROSS26=0,1,1,0` followed by the five other orders in the playback CSV. Use 6500 ms windows without pacing overrides for the three longer runs.

## Release updates

The browser test in `npm run test:update` serves the old worker and entry files, the current release and a simulated next release with one-hour HTTP cache lifetimes. It leaves the first tab open. It checks the entry script, an imported module, CSS, unrelated caches, the clean navigation path, a repeat load and an offline reload. A test with a fresh document but stale in-memory code motivated setting `no-store` on script and style responses sent from the worker to the page. The worker still retains its own complete local release. Four consecutive upgrade rehearsals passed after that change.
