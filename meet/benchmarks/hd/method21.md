# Reproducing the 0.3.0 camera experiments

These are development tools for an isolated browser with recorded inputs. No meeting credentials or public discovery relays are involved. The release page does not import the experiment runners.

## Inputs and setup

Use a full checkout that contains [the 0.2.0 control](https://github.com/pseudosavant/ps-web-tools/commit/b671fbf8d15fb011d8e19e71c3b28ec542d59d89). Run commands from the meet directory with a current Node version that supports Float16Array. Use a Chromium browser with hardware acceleration. Set `PLAYWRIGHT_PATH` to the installed Playwright module directory and `CHROME_PATH` to the browser executable if needed. No new packages are installed by the runners.

Set `HD` to the private fixture directory from the [earlier study](STUDY18.md#reproduction). The paired kernel tests default to the first four 1920 × 1080 frames of scene 111 in `round18/holdout`. Set `SCENES21` to a comma-separated list for the other VCD clips. Scene 13 is in `round18/hard`. Set `NFRAMES` to a count between 1 and 48 per clip. Keep this number small on memory-constrained devices. The quality pass holds its inputs for reuse. Do not commit media, local paths or user information.

## GPU experiments

[The runner](gpu21.mjs) routes requests to local files in a disposable browser. The [variant builder](trials21.mjs) changes archived sources only in memory. The `release` variant reads the local shipping modules. Use a clean checkout at the revision being evaluated. The first argument selects compare, quality, profile or layers. The second lists mask widths. The following arguments select variants. A plus joins compatible modifications to one graph.

```powershell
$env:ROUNDS = '18'
$env:BATCH = '7'
$env:OUTPUT_HEIGHT = '1080'
$env:LEVEL = 'low'
node benchmarks/hd/gpu21.mjs compare 640,1024,1280 front2 front4 fusesquare1 arena release
node benchmarks/hd/gpu21.mjs compare 1024,1280 rgb3 rgB rgb8 rgb10 rgb11 green
node benchmarks/hd/gpu21.mjs profile 640,1024,1280 release
node benchmarks/hd/alloc21.mjs release
```

- **compare** checks the raw network mask and the composited image, warms twice in each order pair, then alternates which graph runs first. Each timed batch closes the returned bitmaps and waits for the GPU. Each graph sees the same inputs and history eligibility. Image readback is outside the timed region. The paired percentage uses the median of `100 × (1 − candidate / control)` over pairs. It can differ from a ratio of the two column medians. The two order columns separate control-first and candidate-first results. Short runs can favor either order as clocks and load change.
- **quality** performs just the comparison. Set `PORTRAIT=1` to test the portrait geometry on a centered crop. Set `LEVEL=replace` for image replacement. Exactness means zero differences on the evaluated samples. The labels option below compares pre-history opacity against scaled annotations in landscape. Moving pixels are those whose labeled opacity differs from the previous frame by more than 0.1.
- **profile** requires GPU timestamp queries. The GPU columns cover inference, history and final composition. The upload and submission numbers are host times. The separate **layers** mode adds compute-pass boundaries and changes overhead. Use it to find expensive stages. Use paired tests for overall speed.
- [alloc21.mjs](alloc21.mjs) replays graph construction with the actual model weights on a recording backend. It checks both orientations, binding uniqueness and the write/read sequence of every reused allocation. Its byte counts cover requested network buffers. The browser, textures, GPU caches, drivers and temporary objects outside the network are additional costs.
- Set `GL21=1` for WebGL experiments. Add `WARM21=1` to run the shader specializer before the comparisons. Use a fresh shell or clear these variables before running WebGPU tests. For the camera transfer experiments use `VIDEO21=1` to present the same frames as VideoFrame objects.

```powershell
$env:SCENES21 = '13,111,112,114,115,127,137,139,141,144,154,156'
$env:NFRAMES = '4'
$env:LABELS21 = '1'
node benchmarks/hd/gpu21.mjs quality 448,640,1024,1280 release
```

Save each stdout stream as UTF-8 JSON lines in a separate `NAME.jsonl` file in an empty local directory pointed to by `LAB`. To generate a combined CSV use `node benchmarks/hd/kernels21.mjs NAME OTHERNAME`.

## Playback and energy

[call21.mjs](call21.mjs) runs two endpoints in a new browser on the same laptop. Set `TEST_CAMERA` to the recorded 1920 × 1080 progressive 30 fps Y4M input from the [playback study](STUDY20.md#reproduction). The launcher supplies a fake camera and never opens a real device. It uses one VP8 video stream, a small local preview, loopback WebRTC and the actual browser video element at the receiver. The two pages share hardware. This does not measure performance across separate devices or over a congested network.

```powershell
$env:RECEIVER19 = 'xl1024'
$env:HEIGHT19 = '1080'
$env:WINDOWS19 = '3'
$env:WINDOW19_MS = '10000'
$env:REVERSE19 = '0'
$env:BLUR19 = 'low'
node benchmarks/hd/call21.mjs stock
node benchmarks/hd/call21.mjs release
```

Use `xl1024` for the fixed 1024 × 640 XL mask, `xl` for fixed 1280 × 768 XL and `adaptive` for the normal XL size controller. With `adaptive`, append `+auto` to the variant for the default automatic edge detail. Set `HEIGHT19=720` for the default output. Append `+noise` to the release variant for the opt-in foreground filter. Use the seeded recording described in [the noise study](noise21.md) to test that option.

Each call alternates a 1920-pixel and a 480-pixel viewing width in four blocks. Order is large, small, small, large or the reverse with `REVERSE19=1`. Both endpoints must stay visible. Each block settles for two seconds before measuring. Fixed output tests reject resolution changes. Adaptive tests count full-HD windows only when every sampled video and receiver report in that window is 1080p. XL occupancy uses the sender's mask-change trace on the same approximate time axis. The sender counters include settling periods. The playback columns exclude them. Displayed fps is the video element's total frames less its dropped frames, divided by elapsed time. Receiver delay is measured from the arrival of the last packet to expected display. It excludes capture, processing, encoding and network transit.

Set `ENERGY21=1` only on Windows computers with the package 0 RAPL counters and PowerShell 7. [The meter](meter21.ps1) reads paired cumulative energy and time values from the local Windows Energy Meter. Microsoft documents [the energy units](https://learn.microsoft.com/en-us/windows-hardware/drivers/powermeter/energy-meter-interface). The counters on this laptop report picowatt-hours and milliseconds. The harness converts the energy delta to joules, checks that the clock advanced by the expected duration, and sums only measured windows. Average watts use those intervals. Millijoules per frame use the actual displayed count. The package includes unrelated activity. It does not measure the display, radio or battery discharge. Avoid concurrent benchmarks.

CPU time is summed across the isolated browser's processes from [Chromium's SystemInfo counters](https://chromedevtools.github.io/devtools-protocol/tot/SystemInfo/#method-getProcessInfo). The GPU process counter is time spent on the CPU. A process that exits between samples can be missed, so the CSV counts these exits. No process IDs are saved. The number of busy CPU cores is an average over measured wall time.

Save each call to a separate `NAME.json` in `LAB`. Run `node benchmarks/hd/results21.mjs NAME OTHERNAME` to validate the windows and write CSV. The [meter tests](meter21.test.mjs) exercise resets, stalled counters, changed resolutions and time weighting.

## Reading the tables

The [kernel table](measurements/kernels21.csv) groups short runs by tag. Early rows called `intermediate` use temporary storage reuse plus scalar opacity on Small or three-channel input on XL, before the new first layer and direct import were added. The corresponding variants are `arena+scalar` and `arena+rgb3`. The later rows called `release` use the combined renderer. The flags in [trials21.mjs](trials21.mjs) identify the other combinations. The GPU query columns on `layers` rows are split across groups of operations. The `inference` column on those rows covers only the initial pass. The layer probe forces additional pass boundaries. Use `profile` rows for whole-network times.

For the camera comparisons set `YUV21=1` and point `TEST_CAMERA` at the same unmarked 1080p recording as the calls. To test the rescaling prototype, also set `OUTPUT_HEIGHT=720` and run `node benchmarks/hd/gpu21.mjs compare 448,640,1024 resize`. The reference draws each full frame into a 720p worker canvas. The test samples the original external frame into the camera texture. These changes are isolated to the harness.

The [call rows](measurements/calls21.csv) use these groups. The [playback table](measurements/playback21.csv) sums exposed times and counters for the two calls of each variant in each group. Each call has four blocks. Its total measured seconds divided by its window count gives the window duration. The `reverse` flag selects the order. The `hd` column counts 1080p windows, so it is zero by design in 720p cases. A display gap counts callbacks at least 100 ms apart. The CPU counter and the reported frame rate can span slightly different clock intervals.

| Group | Test |
| --- | --- |
| A, B | Fixed 1080p output with XL at 1024 then 1280 |
| C, D | 720p Automatic then 1080p adaptive XL |
| N, E | Seeded grain at 720p Automatic then 1080p XL 1024, with and without filtering |
| F, G | 1080p XL 1024, VP8 vs H.264 then VP8 vs VP9 |
| H | Scaling the recorded camera to 720p with the browser canvas or the experimental direct resize path |
| J, K | Cap tests at 720p Automatic and 1080p XL 1024 |
| P, Q, R | Investigating 24 fps capture. Compare the original limiter with an unchecked camera rate, a sender-only cap and the final effect ceiling |
| input, small | Initial single conversion and 384-wide packing probes. Only one pair for the latter |

The 30 fps tests have the same direct-reader pacing under both policies. For 24 fps tests the unqualified `+fps24` variant reproduces the intermediate limiter. Use `+fps24+ceiling` for the release. The `+senderCap` variant keeps capture at 30 fps and caps WebRTC alone. The `+nativeRate` variant bypasses the second pacing check. The harness requests the lower camera rates as hard maxima and verifies that the browser granted the requested value. The app uses a camera preference and a sender ceiling. Actual camera rates vary.

Run `node benchmarks/hd/playback21.mjs A B C D N E F G H J K P Q R input` on the private call logs. Each letter requires four files with suffixes 1 through 4. The per-variant rows require both viewing orders, equal options, a valid sender and visible playback in every interval. The rows for `small` are available individually in the call table.

### Matched codec images

Use the [marked loop setup](codec18.md) with `LAB` pointing to the directory containing `marked.y4m`. Set `CASES` to `picture21Default,picture21H264,picture21VP9` with `RUNS=2`, `DURATION_MS=24000`, `CODEC18_STRIDE=5` and the pinned HD output. Capture `npm run --silent bench:hd` as UTF-8 JSON lines in `codecFinal.log` in the results directory. Restore `LAB` to that directory and run `node benchmarks/hd/picture21.mjs`. The [picture table](measurements/picture21.csv) checks the negotiated codec, fixed dimensions, mask size and matched strip counts. It includes a separate equal-weight comparison for IDs shared by all three codecs per round.
