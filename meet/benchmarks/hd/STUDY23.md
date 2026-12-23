# Room to Meet 0.5.0 video and call measurements

December 22, 2026. Edge 159.0.4402.55 on Windows. Ryzen 5 5500U with integrated Radeon graphics. The browser reported AMD driver 31.0.21923.11000. The comparison build was [0.4.1](https://github.com/pseudosavant/ps-web-tools/tree/151a3e2c3ad3d5649308587eab446fb3ec8d22bf/meet).

## Why H.264 looked soft

[Rate tests](measurements/rate23.csv) · [Meeting samples](measurements/app23.csv)

A 1080p30 recording drove a local WebRTC connection. With the usual 3,500 kbps cap, one stable three-second interval had 5,183 kbps available and a 3,500 kbps [browser target](https://www.w3.org/TR/webrtc-stats/#dom-rtcoutboundrtpstreamstats-targetbitrate). Hardware H.264 actually sent 322 kbps at 30 fps with mean H.264 quantizer 49.34 and no reported quality limitation. The same behavior occurred without effects. The separate two-tab test without effects averaged 402 kbps.

| Startup condition | Actual kbps | Browser target kbps | Mean H.264 QP |
| --- | ---: | ---: | ---: |
| Normal | 322 | 3500 | 49.34 |
| Motion hint | 308 | 3500 | 50.82 |
| Detail hint | 316 | 3500 | 50.84 |
| Text hint | 318 | 3500 | 50.87 |
| High priority | 313 | 3500 | 50.82 |
| 24 fps | 296 | 3500 | 50.77 |
| 6000 kbps ceiling | 432 | 5054 | 48.51 |

The [isolated test](rate23.mjs) also tried changing frame size and bitrate in place. Neither reliably cleared the problem. Software VP8 and VP9 reached 3,162 and 3,593 kbps. The experiments used 30 fps or less. Short measurement windows can count slightly more than 30 frames per second at their boundaries.

Changing the encoder **after** bandwidth estimation made a large difference. We tried starting with VP8 for 100 to 2,200 ms after playback, then choosing H.264. We also switched directly between two already negotiated hardware H.264 profiles. Both approaches got past the low starting rate. The second approach keeps the camera on hardware.

The reverse test started in Main at 532 kbps. Returning to Baseline after a brief 2,200 kbps cap delivered 2,373 kbps at 30 fps. Simply leaving Main running gave 284 and 311 kbps in successive five-second windows. The new profile itself cannot explain the gain.

We held the target down briefly for the new encoder, then returned to the same 3,500 kbps cap. With initial caps of 1,200, 1,800 and 2,400 kbps the next 5.4 seconds averaged 1,344, 2,043 and 2,573 kbps respectively, all near 30 fps. An unrestricted profile change reached 3,786 kbps at just 20 fps. After that, a 600 kbps cap gave 605 kbps at 5.2 fps. A lower cap can cost frames. Short intervals can exceed the target.

This pattern strongly implicates rate control at encoder startup on this particular Windows path. Chromium has separate [hardware rate control and AMD handling](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/media/gpu/windows/media_foundation_video_encode_accelerator_win.cc) and [rate control feature switches](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/media/gpu/windows/mf_video_encoder_switches.cc). The source describes upstream Chromium. We cannot isolate an Edge, Media Foundation, firmware or driver bug from these counters. A disposable test page crashed when forcing an experimental browser rate controller. We discarded that override. The app requires no browser flags.

### What the app does

* Start as usual. Retain the existing power preference, codec list, direct media connection, quality caps and screen share behavior.
* Reuse the 1.5 second stats poll. Require consecutive HD intervals at 20 fps or better with an efficient H.264 encoder, stable target of at least 1.6 Mbps, actual rate below 40% of target and mean QP of at least 42. Require an unconstrained sender, spare estimated bandwidth and less than 1% outgoing packet loss. A quiet, clean scene sending few bytes does not qualify.
* Check for a different negotiated Baseline or Main H.264 profile with the same packetization mode. The browser must expect smooth, power-efficient encoding at the requested size. Try once per camera publication. No new offer, device access or raw camera bypass.
* Use a temporary ceiling of 2.2 Mbps at 1080p, scaled by the short edge and bounded by the current limits. Check again on the next poll before switching. Restore the current adaptive cap one poll later. The normal congestion controls remain active. A browser can decline or ignore the preference.

In a separate 2,200 kbps startup test, stepping the cap to 600 kbps cut actual output to 601 kbps and 8.1 fps. Raising it to 1,800 and 3,500 kbps recovered 25.5 and 30.0 fps. This exercises the sender's limits on a local connection. It does not simulate an actual congested link.

## Receiving end

[Playback measurements](measurements/calls23.csv) · [Frame-matched picture tests](measurements/picture23.csv)

The two-tab test runs the camera, preview, segmentation, Low blur, hardware encode, transmission, decode and visible player on the same laptop. It alternates 480 and 1920 CSS pixel viewing widths. The sender measures the interval including settling time. Displayed fps comes from the media element's total frames minus drops over four measured windows. [Browser frame callbacks](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) give the estimated capture-to-display ages. These estimates include clock reconstruction and start at the track's timestamp. They do not measure optical lens-to-screen latency. Timing and energy runs avoid the readbacks used in the separate picture test.

| 1080p run | XL grid width | Payload Mbps | Mean QP | Sent fps | Displayed fps | Age ms | Browser cores |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Immediate, early1 | 1024 | 0.43 | 47.7 | 28.38 | 27.74 | 158 | 1.90 |
| VP8 then H.264, late1 | 1024 | 3.43 | 22.6 | 23.84 | 23.29 | 148 | 1.73 |
| 1.8 Mbps startup, light1 | 1024 | 1.94 | 26.3 | 29.35 | 28.74 | 129 | 1.75 |
| 2.2 Mbps startup, fix1 | 1024 | 2.59 | 23.5 | 29.05 | 28.54 | 127 | 1.88 |
| 2.2 Mbps startup, fix2 | 1024 | 2.63 | 23.4 | 29.40 | 28.84 | 136 | 1.98 |
| 2.2 Mbps startup, full1 | 1280 | 2.34 | 24.1 | 28.70 | 28.44 | 142 | 2.05 |
| 2.2 Mbps startup, full2 | 1280 | 2.93 | 22.2 | 25.05 | 21.89 | 269 | 1.99 |
| 1.8 Mbps startup, liteXL | 1280 | 2.33 | 24.9 | 27.41 | 24.09 | 219 | 2.07 |
| 1.8 Mbps startup, liteXLb | 1280 | 2.07 | 26.1 | 29.49 | 25.74 | 199 | 2.09 |

Age is the mean of window medians. Processing and presentation overlap. The [package meter](STUDY21.md#power-and-cpu) includes other work. It read about 10.8 W throughout the main comparison. The earlier baseA, rawA and baseB checks were in a different power range. No battery saving is established. Browser cores include both participants.

The first runs used the previous GPU pipeline. The second used the new pipeline in reverse viewing order. Each had four five-second viewing windows. The model ran at a fixed grid to expose its cost. Full2 had 52 dropped frames and 39 callback gaps of at least 100 ms. Its worker p95 rose to 70 ms and receiver buffering increased. The 1024 grid had only two to three such gaps. Full XL reached the high twenties but lacked consistent headroom. The two lower-cap repeats on the final build still fell short. Even at 29.49 encoded fps, the receiver displayed 25.74. Separate devices could behave differently.

The adaptive calls provide an important cross-check. With normal adaptation, adaptiveA delivered 27.89 fps at 1080p using the 1024 grid. Giving the GPU two extra seconds to settle after a model change delivered 27.13. Requiring more headroom to enter the largest grid delivered 26.19, with a temporary step down to 720p. None of those three runs reached the 1280 grid. The stricter upgrade threshold cannot explain a difference on its own when the upgrade never happens. These short runs show substantial variability.

The standard 720p test chose the 640-wide mask. It displayed 29.17 fps at 1.94 Mbps with a 92 ms mean of estimated median frame ages and no callback gaps of 100 ms or more. Both tabs together averaged 1.18 CPU cores. The 1024-grid 1080p tests averaged 1.93. Lower CPU use is useful headroom, even though package power stayed similar.

The [picture test](codec18.js) matches frame IDs in the processed local video and the received video. It samples six strips, each three rows high at 1920 pixels wide. RGB PSNR, signed luma gradient retention and local luma SSIM measure compression relative to that same processed preview. SSIM uses uniform non-overlapping 8 × 3 windows. This is a strip score. It cannot establish scene-wide perceptual quality or segmentation accuracy. The sampler slows the call and can miss frames. The two runs reverse test order. Content varies among matched pairs.

The first picture sweep compared immediate Baseline startup with a direct switch to Main at the given ceiling. Each result averages two runs. The 5 Mbps case was a lab test of higher bandwidth. It does not change the product defaults.

| Configuration | Matched frames | RGB error out of 255 | RGB PSNR dB | Gradient retained |
| --- | ---: | ---: | ---: | ---: |
| Immediate, 3.5 Mbps | 30 | 4.47 | 31.66 | 55.75% |
| Switch, 2 Mbps | 27 | 1.42 | 41.79 | 90.65% |
| Switch, 3.5 Mbps | 36 | 1.11 | 44.19 | 94.20% |
| Switch, 3.5 Mbps with noise reduction | 30 | 1.12 | 44.13 | 93.72% |
| Switch, 5 Mbps | 29 | 1.00 | 45.22 | 95.12% |

The final sweep used the revised moving-edge shader and the 2.2 Mbps temporary cap. Both the 1024 control and the 1024 recovery used the same grid, model and 1080p blurred output. The 1280 run tested the full XL graph with the same cap sequence.

| Staged comparison | Matched frames | Mean payload kbps | RGB error | PSNR dB | Strip SSIM | Gradient retained |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1024 immediate | 35 | 335 | 4.73 | 31.20 | 0.949 | 52.82% |
| 1024 recovery | 34 | 1638 | 1.34 | 42.15 | 0.991 | 90.81% |
| 1280 recovery | 29 | 1807 | 1.39 | 41.63 | 0.990 | 90.84% |

Each frame was compared with its own processed source. Only four frame IDs were common to all three configurations. The large compression improvement repeated in both run orders. The small difference between the two recovered grids is too uncertain to rank. The separate unmarked playback test is the basis for the fps numbers.

## GPU and motion

[GPU measurements](measurements/kernels23.csv) cover 584 paired batches across 50 comparisons. Each batch measures synchronized render time divided by frame count. The trials vary the intermediate decoder tile, the final tile, local caching, arithmetic precision and the edge rule. The percentages use the median saving within pairs. The two time columns are separate medians.

| Final GPU build vs 0.4.1 | Previous ms | New ms | Paired saving | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| 1024 × 640 | 11.87 | 11.87 | 0.00% | 12 of 24 |
| 1280 × 768 | 14.97 | 15.02 | 0.61% | 14 of 24 |
| 640 × 1024 | 15.68 | 15.47 | 2.61% | 9 of 14 |
| 768 × 1280 | 20.59 | 20.02 | 7.15% | 10 of 14 |

The new intermediate decoder computes 64 × 4 output tiles. Each thread computes four adjacent outputs on the 1024 grid. The larger grid uses 64 threads across and one output per thread. The isolated tile trials preserved every tested raw mask and RGB value. The combined build also preserved the raw masks. Intended changes in fractional opacity account for the output differences. The landscape tests used the YUV loop. The portrait trials used rotated fixtures on this laptop. They do not predict performance on a phone. Small timing differences can change with test order and competing work.

Caching the low-resolution features in workgroup memory cut repeated reads, at the cost of another barrier. Caching just the final stage won 8 of 9 pairs at 1024 initially, then lost 16 of 22 on repeat. Half-precision interpolation changed 88,788 and 117,031 raw mask values respectively, up to two levels in the final 8-bit output. Neither approach earned a place in this release.

[Edge scores](measurements/mask23.csv) · [Sensitivity by clip](measurements/sensitivity23.csv)

We searched 162 alternatives plus the shipping control on 805,749 sampled pixel pairs from five development clips. Two finalists and the previous correction shared the same raw predictions, history, camera colors and timestamps. We replayed every pixel of 48 consecutive frames from each of 12 clips at each grid, for 1,152 scored frames. The [existing test splits, source restrictions and metric definitions](mask22.md) apply. These are real subjects on composited backgrounds. Six clips were excluded from this sweep. They have appeared in earlier studies, so this is a limited check on generalization. The two-person clip is reported separately.

The wider correction increases the response to unambiguous motion, caps each input opacity change at 0.17, and fades near-transparent tails over the last 0.29 of the opacity range. History and model weights do not change. The faster candidate improved some moving pixels but added flicker.

| Six clips outside the sweep, lower is better | Motion | Missing on entry | Trail on exit | Stable-edge flicker |
| --- | ---: | ---: | ---: | ---: |
| 1024 previous | 23.305 | 14.231 | 19.488 | 1.402 |
| 1024 wider | 23.245 | 14.027 | 19.318 | 1.400 |
| 1280 previous | 23.031 | 12.820 | 20.367 | 1.212 |
| 1280 wider | 23.001 | 12.652 | 20.198 | 1.210 |

All 11 single-person clips together showed lower entry and trail error even after dropping any one clip. Seven had less trailing at each size, two had more and two were unchanged to the reported precision. The overall motion average is sensitive to how many moving pixels a clip contains. Giving each of the six clips equal weight increased mean motion error by about 0.1 point out of 100. Clip 114 got worse by about 0.46 point on motion and 0.28 on trails. Subjects the model misses entirely remain a limitation. No claim of artifact-free movement follows from this test.

## Noise, audio, framing and reliability

[Noise measurements](measurements/noise23.csv) · [Confidence variation](measurements/grain23.csv) · [Wider transition](measurements/ramp23.csv)

The optional foreground filter stays at 96 probes. At 1080p in the [isolated chart test](noise21.md), strong synthetic noise produced flat-region RGB error of 7.78 without filtering and 4.76 with it. Temporal residual fell from 10.99 to 6.73. All tested counts left the clean chart untouched. Fine texture contrast fell from 1.01 to 0.86 under heavy noise, a reason to keep the feature optional.

Reducing the samples to 64 lowered one heavy-noise median from 5.30 to 4.73 ms, with the same output at full activation. But in a separate [neutral-field simulation](grain23.mjs) with 1,000 frames per noise level, the mean frame-to-frame change in filter strength at a 3.5 input scale increased from 0.161 to 0.197. At 32 samples it reached 0.265. A wider transition reduced that variation to 0.127, yet raised the actual noisy chart's temporal residual from 4.56 to 4.87. At 128 probes the residual was 4.62 and runtime slightly higher. We kept the measured compromise. These are simulated grain tests. They cannot characterize the noise spectrum of an individual webcam.

### Full meeting checks

The [meeting samples](measurements/app23.csv) come from the actual UI with a prerecorded HD camera. The integration harness runs a host and a guest, a real WebRTC connection, an isolated local discovery simulation, audio and the meeting UI. During the first seconds it also exercises reactions, moderation and the mic meter. The very narrow guest window is 320 pixels wide. The first unblurred call recovered from roughly 285 kbps and QP 51 to 2.1–3.0 Mbps and QP 22–29, with steady samples at 30 encoded fps. The same call switched to VP8 on request and back to hardware H.264. A raw camera test cannot establish effects performance.

[The output trace](measurements/adapt23.csv) shows grid width and output height relative to the first composited frame. The camera requested Low blur, packed XL and permission to use 1080p. The app reduced output to 720p after the initial XL upgrade. Giving the new graph two extra seconds to settle in appE only delayed the reduction. With standard timing in appF, the renderer returned to 1080p with a reduced 512-wide mask, then lost even more detail. During this retry the eight receiver intervals ending at 1080p averaged only 17.2 displayed fps. This explains why the faster controlled replay alone would overstate reliability.

For explicitly selected packed XL, a fallback to a small mask no longer qualifies the output for an immediate HD retry. When the source fits and the XL renderer is available, the app first waits for the XL grid and five healthy delivery windows. Network and CPU pressure can still reduce resolution. Other renderers, smaller sources and the default settings keep their existing behavior.

In the two final full-app runs, appG and appH, the mask recovered to 1024 before the 1080p retry. Neither dropped below 512 after reaching XL. The retry lasted about two seconds, then playback returned to 720p. Across 21 intervals each, the viewer averaged 25.65 and 25.44 fps, mostly at 720p. AppF averaged 22.83. This small sample includes startup, profile changes and resolution changes. The traces support the recovery sequence. They do not establish a precise general speedup. Neither call sustained 1080p30.

The 720p default stays in place. For a quality experiment on this laptop, enable 1080p with effects, choose XL WebGPU and allow automatic reductions. The 1024-wide XL grid at 1080p is the most promising controlled result. Matching 30 displayed fps throughout a complete meeting remains open.

### Reliability and controls

* Two local automatic-admission calls with a simulated 90 ms relay delay still played media after lobby relay traffic stopped. Median join-to-playback time was 1.42 s. Two more with direct discovery disabled used fallback discovery and took 3.42 s. These tests do not establish public relay availability.
* In two 4.5-second runs per case, a synthetic 720p camera sent 30 fps to one local viewer. Six local copies selected 213 × 120 at 11.95 fps per viewer and 1.22 Mbps total. This is a test of the existing group limits and the cost of multiple encodes. It is separate from the HD tests.
* The connection panel reuses local stats and discards its history with the publication. A regression test checks that sending and receiving details, device identifiers and histories stay out of exported diagnostics. The narrow guest layout checks for overflow.
* The existing mic meter flags continuous near silence after 80 samples, about 5.2 seconds. Repeated full-scale peaks trigger a separate hint. A single peak and the speaker check do not trigger it. Unit tests exercise the thresholds, device switches and graph cleanup.
* Viewer framing remains optional. A single delayed detection used to shut down the feature. The new handler drops the stale result, keeps the visible crop and asks for a fresh observation. After three consecutive late results it gives up. Animation updates are spaced by at least 32 ms during movement. Camera capture and transmission stay capped at 30 fps.

## Reproduction

The experiments use the existing private [camera replay](STUDY21.md), [motion fixtures](mask22.md) and [framing clip](framing21.md). Set `HD` to the lab root, `LAB` to a fresh private results directory, `CHROME_PATH` to Edge, `PLAYWRIGHT_PATH` to Playwright and `TEST_CAMERA` to `round18/meeting.y4m`. The picture test uses `round18/marked.y4m` and the round18 lab. Do not use private invitations or a live camera. Run the following from `meet`. Run only one GPU timing job at a time.

~~~powershell
node benchmarks/hd/rate23.mjs default+steps+resize startHigh+steady motion detail text priority fps24 vp8 vp9
node benchmarks/hd/rate23.mjs profile+wait3200+seed2200+steps main+profile+wait3100+seed2200 main+wait3400+steady
$env:ENERGY21='1'
$env:DECODER22='1'
$env:RECEIVER19='xl'
$env:HEIGHT19='1080'
$env:WINDOW19_MS='5000'
$env:WINDOWS19='1'
$env:BLUR19='low'
node benchmarks/hd/call21.mjs release+hardware+seed2200
$env:STUDY23='1'
$env:YUV21='1'
$env:ROUNDS='24'
$env:BATCH='6'
$env:NFRAMES='8'
node benchmarks/hd/gpu21.mjs compare 1024,1280 release
node benchmarks/hd/mask22.mjs all 1280 edges
node benchmarks/hd/mask22.mjs all 1024 edges
node benchmarks/hd/mask22-summary.mjs edges1280 edges1024
node benchmarks/hd/mask22-summary.mjs --sensitivity edges1280 edges1024
node benchmarks/hd/grain23.mjs
$env:API21='webgpu'
$env:HEIGHT21='1080'
$env:PROFILES21='stock,axisGuard'
$env:N21='96'
$env:BATCH21='6'
node benchmarks/hd/noise21.mjs
$env:RECOVERY23='1'
npm run test:call
~~~

Set `RECEIVER19` to `xl1024` for the smaller grid and `adaptive` for automatic sizing. Reverse the viewing order with `REVERSE19=1`. Omit `+seed2200` for immediate hardware startup. The seed benchmark applies the staged caps directly, without waiting for a fault, then measures steady state. Only `test:call` exercises the product's actual decision. Use `BLUR23=1` with that check to request 1080p effects. Use `LONG23=1` for the 22-sample viewer check and `SETTLE23=1` for the experimental two-second settling interval. The old retry behavior in appE and appF predates the five-window guard. The final appG and appH pair uses the release behavior. The normal integration test uses a smaller synthetic source.

For the reliability tests run `npm run bench:join` in a fresh shell with `RUNS=2`, `RELAY_MS=90` and `MODES=automatic`. Use `LOBBY_ONLY=1` and `RELAY_ONLY=1` separately. Run `npm run bench:video` with `DURATION_MS=4500`, `RUNS=2` and `VIEWERS` set to 1 then 6. Test framing with `npm run test:framing` using the generated fixture or `FRAMING_CLIP` pointing to the private test clip 14.

The initial kernel sweep uses the 12 workgroup names in [the measurements](measurements/kernels23.csv), 8 rounds of 5 frames and four YUV inputs. For portrait tests set `PORTRAIT=1` and `YUV21=0` to use the labeled PNG fixtures. The [candidate generator](trials23.mjs) pins the control. To repeat the motion screen set `LAB` to the existing sample directory and run `python benchmarks/hd/mask22-sweep.py` with `STUDY23=1`. For the noise sweep set `N21` to 32, 64, 96 or 128. `GRAIN23=3.5` tests moderate noise. `RAMP23=1` tests a wider transition.

In a fresh shell with the same local browser and fixture paths, run the following picture test. To compare the original set of caps use `picture21H264,picture23Profile,picture23Noise,picture23Lower,picture23High` and a duration of 14000 ms. Each log is JSON Lines. [The report tool](report23.mjs) emits the selected scalar columns only.

~~~powershell
$env:LAB="$env:HD/round18"
$env:SUITE='call'
$env:TEST_CAMERA="$env:LAB/marked.y4m"
$env:FRESH18='marker'
$env:CODEC18='1'
$env:CODEC18_STRIDE='5'
$env:HD_OUTPUT='1'
$env:PIN_OUTPUT15='1'
$env:PREFER_H264='0'
$env:CASES='picture21H264,picture23Fix,picture23XL'
$env:DURATION_MS='15000'
$env:RUNS='2'
npm run --silent bench:hd
~~~
