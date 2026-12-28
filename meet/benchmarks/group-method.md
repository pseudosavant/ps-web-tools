# Measuring group calls

Use `npm run bench:group` in the meet directory with Playwright and Chromium. This is a local load test. Each participant has a separate browser context, an isolated storage area and synthetic devices. They run the full application in one browser process tree. They share a processor, GPU and network stack. Eight people in this setup can mean 56 outgoing camera copies and 56 incoming videos on one machine.

The runner uses the real lobby, admission checks and peer connections. It substitutes local discovery, disables STUN and makes the screen picker return a synthetic camera. The loopback fixture binds only to 127.0.0.1 on an ephemeral port. With `WS_PATH` set, it substitutes a loopback socket in the test document's connection policy and uses real WebSockets to keep discovery traffic off the Playwright control channel. It leaves the installed app and public site untouched. This is the preferred mode for six and eight contexts.

## Running a comparison

The [late arrivals and sharing checks](group-0241.md) document two more scenarios. With `LIVE_JOIN=1` and `LATE_VIEWER=1`, the final guest waits until an existing group of at least six people has settled at 240p. The `late` row lists each camera preview as triples of elapsed milliseconds, frame height and frames at that size. Use a thumbnail layout and one or two cameras. Set `CHECK_EXPAND=1` with a single camera to verify that a pin restores detail.

With `GROUP_STRESS=1`, `SHARE_RATES=12,0,0,12` compares four shares in one call. Zero uses the requested rate. Other values constrain only the synthetic source. The fixture requests 1280 × 720. The screen rows include source rate, median received height, playback frames per second per viewer and timer delay on the sharing device. Compare the actual rates, since the synthetic device can run below the requested maximum. Without `SHARE_RATES`, the original fixture keeps its default source size and rate.

Set `CHROME_PATH` to a browser executable. Point `PLAYWRIGHT_PATH` and `WS_PATH` to existing local installations of Playwright and the Node ws package. The application does not depend on these tools. For the older version use `MEETING_ROOT` with the path to the extracted meet directory at [0.17.0](https://github.com/pseudosavant/ps-web-tools/commit/13972bf). Keep the test driver, browser and settings identical. Run one test at a time. Start a fresh browser process for a cold comparison.

```powershell
$env:PEOPLE = 6
$env:CAMERAS = 2
$env:VIEW_WIDTH = 800
$env:WINDOW_SECONDS = 30
$env:JOIN_GAP = 2200
$env:CAMERA_GAP = 1600
$env:WINDOWS_LOAD = 1
npm run bench:group
```

Everyone enables their mic unless `MICROPHONES` specifies a smaller number. Zero cameras is useful for isolating connection and audio costs. Gaps are in milliseconds. For simultaneous arrivals omit both gap variables. The viewport height is 800 CSS pixels when a width is specified. The default viewport is 800 × 660.

* `BLUR=1` enables background blur for the organizer. `SOFTWARE=1` opts out of the hardware encoding preference.
* `LIVE_JOIN=1` starts the organizer's media before the first guest arrives. Each guest enables their assigned devices in preview. Camera times start with the first guest's preview actions. Use default camera settings for this scenario.
* `CHECK_EXPAND=1` exercises a remote pin, unpin and local fullscreen with one sender in a group of three to six. Use a gallery small enough to request reduced processing. `VIEW_DENSITY` can change the emulated device scale for separate high-density checks.
* `GROUP_TRACE=1` records local timing, video dimensions, frame gaps, requested sender limits and the app's regular video statistics. `MIC_RENEGOTIATE=1` toggles each side's microphone in a two-person call. See [Edge quality tests](edge-quality.md) for the isolated bitrate experiments.
* `LOSS` requests packet loss on the last participant via DevTools. Check the returned RTP loss counts. A successful DevTools command alone does not establish that UDP media was affected.
* `GROUP_STRESS=1` starts local recording, pins and expands a video, shares a simulated screen, reloads the last participant, waits for the recording notice and checks the ZIP export. `STAGE_REPEATS` repeats the measurement window during each recording stage. With cameras on, 60 seconds and 20 repeats give about one hour of recorded time. Set `RECORDING_ARCHIVE` to a temporary ZIP path to keep the synthetic recording.
* `python benchmarks/check-archive.py PATH --participants 6` checks the ZIP directory and CRCs, verifies the number of mic tracks and decodes each file with FFmpeg. It compares the decoded sample duration plus the starting offset to the recorded timeline. The optional `--max-error-ms` flag makes excessive drift a test failure. Track counts and timing cannot establish voice attribution or speech clarity.

## Reading the output

The mesh time starts before the first guest clicks Join. It includes any intentional join spacing. It ends when every client reports both the lobby connection and the call connection for every other participant. The audio check waits for playing audio elements. The camera times run from the first camera click until the receiver's first video frame callback. The last time includes the camera spacing.

During a stable sample window the driver compares two sets of WebRTC statistics and counts presented video callbacks. It checks the number of connections and counts the audio paths with rising energy on each receiver separately. Historical streams can remain in a report after renegotiation. The `inactiveAudio` field counts reports without new energy. The test uses continuous synthetic sound, so a silent path is unexpected. A screen share contributes to aggregate encoding counters. The displayed frame rate and largest frame gap refer to remote cameras. Reported heights are medians across outgoing video copies. Frame callbacks can slow when a display is obscured or the renderer is busy.

The updated driver preserves the previous presentation time when a stream is replaced on the same camera tile. A gap that spans a replacement can therefore include time before the new video starts. A change in connected endpoints, connection attempts, audio path count or camera path count can invalidate the sample. Look for `continuous: false` and missing rates in that case. Keep the failures when comparing completion rates.

CPU is the increase in browser process CPU seconds divided by elapsed time. A reading of 2.5 means about two and a half logical processors across the test browser. It excludes the relay fixture and test runner. GPU process CPU time is separate from actual GPU utilization. With Windows sampling enabled, windows-load.ps1 uses the test browser's process IDs to total private bytes and engine utilization. Each engine has its own scale. The readings cannot establish battery life. The sampler needs a 15 second window or longer.

Synthetic audio exercises many active microphones at once. The numbers describe a particular laptop under load. Physical phones, Wi-Fi contention, geographically distant peers and different video drivers need separate testing.
