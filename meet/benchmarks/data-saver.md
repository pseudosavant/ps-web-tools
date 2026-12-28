# Data saver measurements for 0.22.0

Data saver is opt-in. It caps outgoing cameras at 360p, 15 fps and 500 kbps per viewer. A camera effect can use the same 360p and 15 fps budget. Incoming camera requests use the existing thumbnail mode with the medium gallery hint where appropriate. An already small filmstrip thumbnail stays small. Screen shares retain the receiver's choice of detail with an outgoing ceiling of 10 fps and 1500 kbps. A lower manual or group limit always wins.

Even with Data saver off, two consecutive audio warnings lower the affected viewer's video budget. Two more warnings after that apply a 240p, 10 fps and 200 kbps camera ceiling and a 5 fps, 700 kbps screen ceiling. Each recovery step takes five observations, normally about 7.5 seconds. The second step still requires healthy video. The normal 1.5 second poll now uses fresh remote audio loss fractions even if the browser omits packet totals. The tests exercise synthetic loss and jitter, stale feedback, recovery and independent peer limits.

## One publisher, three viewers

Chrome 159 ran three real loopback connections on one Windows laptop. A moving, textured 720p canvas fed each trial. Results are medians of two trials with the order reversed, three seconds to settle and five seconds of measurement. Payload and encode times are sums across all three outgoing streams. Encode time comes from WebRTC counters. It does not measure CPU or energy consumption.

| Target | Actual height | Frames/s per viewer | Video kbps | Encode ms/s |
| --- | --- | ---: | ---: | ---: |
| Normal camera | 720p | 23.55 | 3718 | 841 |
| Data saver | 360p | 14.25 | 1075 | 302 |
| 270p at 24 fps | 203 to 270p | 22.45 | 1439 | 162 |
| 480p at 10 fps | 360 to 480p | 9.75 | 993 | 207 |
| Pinned screen | 720p | 17.90 | 4858 | 337 |
| Pinned screen with Data saver | 720p | 9.90 | 2972 | 192 |

The camera alternatives shared a 500 kbps ceiling per viewer. The 270p option saved the most encoder time but spent more bandwidth and lost detail. The 480p option used slightly less bandwidth but delivered fewer than ten frames per second. The middle setting kept a consistent 360p in these short trials.

## Four people, two cameras, four active microphones

Two full-app calls used isolated profiles in one browser, fake devices, local discovery and real peer connections. Each call ran three ten-second windows. All participants toggled the setting between windows with five seconds to settle. The comparison kept the same room and streams. Values are shown in trial order.

| Stage | Received height | Video kbps | Browser CPU cores | Displayed fps |
| --- | --- | --- | --- | --- |
| Before | 720p | 2834 / 3290 | 5.55 / 5.73 | 12.75 / 14.49 |
| Data saver | 270p | 822 / 734 | 2.94 / 3.12 | 12.69 / 12.36 |
| Restored | 720p | 2339 / 2030 | 5.64 / 4.54 | 14.39 / 10.37 |

Both calls retained all 12 audio paths and six camera paths. Reported packet loss rounded to zero and audio concealment was at most 0.01%. The second run also measured the worst frame gap during each switch. Enabling took a 479 ms gap and disabling a 569 ms gap. Video reverted to the normal limits. Throughput and frame rate still varied. Hardware encoding reports went from six to zero and back to six as the H.264 copies changed size. A separate earlier attempt using Playwright relay routing timed out waiting for the organizer's Invite button before the call could be measured.

These are short local checks under shared load. They do not establish battery life, audio quality on a congested network or expected savings for galleries that already use small streams.

## Reproduction

In `meet` configure `PLAYWRIGHT_PATH` and `CHROME_PATH` as in the [group method](group-method.md). Set `WS_PATH` to an existing local `ws` installation for the group test. Run the group command twice in separate processes.

```powershell
$env:SAVER_COMPARE = '1'
$env:VIEWERS = '3'
$env:DURATION_MS = '5000'
$env:RUNS = '2'
npm run bench:video
$env:SOURCE = 'screen'
$env:PROFILE = 'pinned'
npm run bench:video
$env:RUNS = '1'
$env:PEOPLE = '4'
$env:CAMERAS = '2'
$env:VIEW_WIDTH = '1280'
$env:VIEW_DENSITY = '1.25'
$env:WINDOW_SECONDS = '10'
$env:JOIN_GAP = '900'
$env:CAMERA_GAP = '1000'
npm run bench:group
```
