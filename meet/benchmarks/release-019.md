# Room to Meet 0.19.1 on Windows

The final 0.19.1 patch extends compact video requests to small three-person galleries. This avoids starting six HD encoders while a group is forming. [The patch measurements](#three-person-follow-up-in-0191) include the impact on later arrivals.

This comparison covers [0.17.0](https://github.com/pseudosavant/ps-web-tools/commit/13972bf), [0.18.0](https://github.com/pseudosavant/ps-web-tools/commit/2efeb0a) and [0.19.0](https://github.com/pseudosavant/ps-web-tools/commit/10a1d97). The clearest improvements were in restarting an Edge camera, bringing up a four-person gallery and keeping six cameras moving. A cold first HD frame in Edge still takes seconds. Eight simultaneous cameras with eight active mics overloaded the laptop on both versions.

## Where to find the evidence

* [Camera restarts and native encoder delays](edge-restart.md) covers physical capture shutdown, restart timing, worker probes and three simultaneous hardware encoders.
* [Group methodology](group-method.md) describes the local browser setup and the individual metrics. [Group experiments](group-experiments.md) covers the tradeoffs behind the new sizes, pinning, packet loss and discovery fallback.
* [Gallery work](gallery-work.md) measures UI changes during pinning, speaker transitions, file transfers and metric updates.
* [Transcription and recording](transcript-upload.md) covers the speech splitter, overlap warnings, local preparation, cancel and resume. No meeting audio was sent to a provider in this comparison.
* [Joining and keyboard access](entry.md) compares nine languages and nine screen sizes. Playwright WebKit on Windows is a partial check for Safari.
* The long calls and live discovery checks below exercise the integrated app. [Per-call measurements](groups-019.csv) include failures.

## Fresh groups

Each browser ran every participant in a different context on a single Ryzen 5 5500U with integrated Radeon graphics. The browsers were Edge 159.0.4402.78 and Chrome 159.0.8154.113. Every trial launched a new browser process. WebRTC, camera adjustments, audio capture, rendering and encoding ran in the application. Local relays, synthetic devices and a loopback network made the load repeatable. The default moving test pattern produced about 20 fps. These calls cannot establish 30 fps camera performance or battery life.

There were 60 trials. Each version ran twice per browser with the order reversed on the second pass, except the eight-camera test ran once per browser per version. Everyone turned on a mic after joining. Cameras started after all receivers were playing audio. The windows were 1280 × 800 for the two-person and four-person single-camera tests and 800 × 800 elsewhere. Four or fewer participants joined together. With six or eight participants, guests joined 2.2 seconds apart and cameras started 1.6 seconds apart. With eight cameras, guest spacing was 3.2 seconds. The sample lasted 35 seconds, or 30 seconds for eight people.

Each pair is the median of successful calls on **0.17.0 → 0.19.0**. Height is the median encoded height across senders in a call. Fps counts presented remote frames per video per second. Gap is the longest time between remote frame callbacks in each measurement window. CPU is logical processors used by the browser process tree. GPU is the Windows 3D engine busy percentage for that browser.

| People / cameras | Passes | Height | Displayed fps | Gap, ms | CPU cores | GPU 3D |
| --- | --- | --- | --- | --- | --- | --- |
| 2 / 2 | 4 → 4 | 1080 → 1080 | 14.32 → 13.15 | 350 → 408 | 2.58 → 2.44 | 57.5% → 51.7% |
| 4 / 1 | 4 → 4 | 720 → 324 | 19.06 → 13.70 | 217 → 175 | 3.30 → 1.75 | 48.1% → 26.2% |
| 4 / 4 | 4 → 4 | 136 → 270 | 8.93 → 11.80 | 425 → 317 | 3.50 → 3.21 | 65.1% → 56.0% |
| 6 / 2 | 4 → 4 | 136 → 136 | 9.62 → 9.12 | 250 → 242 | 3.79 → 3.08 | 56.0% → 34.2% |
| 6 / 6 | 4 → 4 | 136 → 136 | 4.67 → 9.04 | 792 → 409 | 4.76 → 4.79 | 71.1% → 66.7% |
| 8 / 1 | 4 → 4 | 120 → 120 | 8.02 → 8.02 | 267 → 283 | 5.26 → 4.74 | 48.8% → 33.3% |
| 8 / 3 | 2 → 4 | 120 → 120 | 5.14 → 8.00 | 800 → 350 | 7.84 → 6.10 | 66.9% → 51.2% |
| 8 / 8 | 0 → 0 | | | | | |

A single camera at four participants previously sent 720p for a tile about 319 CSS pixels tall. The updated 324p target uses a 15 fps ceiling. This deliberately gives up some motion to reduce load. A pin or fullscreen can request HD again. From the camera click to the last viewer's first frame, the median fell from **14.53 to 2.02 seconds in Edge** and **2.56 to 1.86 seconds in Chrome**. In a narrower four-camera gallery, the previous thumbnail target was too small. Doubling the height improved both detail and motion in these calls.

For six cameras the median CPU use barely changed. The browser delivered nearly twice as many frames. Median private memory across the browser fell from 2,317 to 2,083 MB. With two cameras instead of six, the same laptop used 19% less CPU and 39% less 3D engine time. This translates into more headroom for other work. It does not measure power draw.

The two-camera HD case is still variable. Edge took 10.48 and 10.78 seconds respectively for both pictures to appear. Chrome took 2.73 and 2.48 seconds. Both senders share one encoder service on this machine. The largest gap on 0.19.0 was 8.70 seconds. Separate [Edge quality tests](edge-quality.md) investigate the mid-call gaps.

### Overload

All 28 updated trials with one to six cameras passed. The two failed 0.17.0 three-camera calls were in Edge with eight people. One timed out at 105 seconds waiting for every camera and one lost a connection. The two surviving controls were in Chrome. Comparing those two controls with four updated calls mixes browser populations. Audio concealment reached 30.17% in one Chrome control. The highest in the four updated calls was 0.37%.

At eight cameras a single laptop has to send and receive 56 camera copies and 56 mic paths. Both updated calls initially displayed all 56 videos. By the end Edge had 54 video paths and Chrome had 35. Reported audio concealment was 30% in Edge and 45% in Chrome. Neither call passed. Both controls also failed. Once connections disappear, aggregate deltas can include lost counters. The table excludes those rates. This is a real limit of the test setup. Testing the same room across eight physical devices remains valuable.

## Joining while other cameras are already live

Sixteen further trials used `LIVE_JOIN=1`, `MICROPHONES=2`, `JOIN_GAP=6000`, 800 × 800 windows and 40 seconds of gallery measurements. The host enabled the mic and camera before inviting anyone. The first two guests enabled their cameras in preview. The first guest also enabled the mic. No preview opened a peer connection. All 16 calls passed. Each cell below compares 0.17.0 → 0.19.0. There was one run per browser per version at each size.

The first two columns time the last arriving video across the entire room from the start of the first guest's preview actions. This includes intentionally spacing the guests 6 seconds apart. For eight people it includes a scheduled 36 seconds before the last guest starts. CPU, GPU and fps are averages of the two browser trials.

| People / cameras | Edge, seconds | Chrome, seconds | CPU cores | 3D engine | Displayed fps |
| --- | --- | --- | --- | --- | --- |
| 2 / 2 | 18.31 → 19.07 | 2.73 → 2.87 | 2.54 → 2.17 | 51.4% → 47.0% | 13.50 → 13.42 |
| 4 / 3 | 36.15 → 57.51 | 15.24 → 15.05 | 2.29 → 2.16 | 52.0% → 42.4% | 9.36 → 10.89 |
| 6 / 3 | 35.05 → 39.30 | 28.09 → 27.08 | 2.96 → 2.15 | 51.1% → 33.8% | 9.42 → 9.18 |
| 8 / 3 | 49.39 → 50.22 | 43.14 → 43.46 | 3.64 → 2.95 | 60.0% → 38.7% | 7.89 → 7.73 |

The most concerning Edge run recorded a 30.14 second timer stall during setup, 42 connection attempts for 24 connected endpoints and a 33.62 second wait after the last guest clicked Join. The new gallery settings lowered steady-state demand for six and eight people. They did not solve the cost of joining a group with active HD cameras.

In the CSV, `groups` denotes the first 60 trials. Its connections and audio timers start with the first guest and the camera timer starts with the first camera click. The 16 `rolling` entries use the common start before guest preview. Blank rate cells indicate failed samples. The camera bitrate column totals all outgoing video copies. The heights and gaps are measured in pixels and milliseconds.

## Three-person follow-up in 0.19.1

In a compact three-person gallery, the browser can start six HD video copies even if every camera tile is 312 pixels tall. In Edge, subsequent arrivals could spend seconds waiting for those encoders. For normal three-person tiles at least 170 CSS pixels tall and no taller than 330 physical pixels, the new hint requests a 324p camera with a 15 fps ceiling. Existing smaller thumbnail budgets stay in place. A three-tile arrangement with a shared screen skips this change. A processed camera can work at 480p when the local view is small and both viewers explicitly request compact galleries. Any full-size request restores the normal processing budget. The two-person camera profile is unchanged.

In the first Edge experiment, the three-camera startup fell from 28.02 to 3.55 seconds. In two staged four-person trials per version, the last frame arrival time fell from 35.19 and 49.80 seconds to 13.93 and 13.70 seconds. The release added stricter checks for older peers and mixed screen layouts. I then repeated the comparison with the final files. The following table uses one fresh three-camera trial per browser per version. Three mics were already playing, all cameras started together, windows were 800 × 800 and measurement time was 32 seconds. Times run from the camera clicks until all six remote videos present a frame.

| Browser and version | All cameras | Encoded height | Delivered fps | CPU cores | 3D engine | Private MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Edge 0.19.0 | 27.46 s | 1080 | 13.46 | 5.96 | 71.6% | 1,477 |
| Edge 0.19.1 | 3.59 s | 324 | 12.92 | 1.97 | 41.9% | 1,053 |
| Chrome 0.19.0 | 3.90 s | 720 | 10.63 | 4.91 | 69.8% | 1,394 |
| Chrome 0.19.1 | 3.16 s | 324 | 12.17 | 2.05 | 42.9% | 1,103 |

In these calls the browser reported power-efficient encoding on all six old streams and none of the smaller ones. Hardware preference remains on. Processing fewer pixels still reduced CPU use. The cost is a lower motion ceiling and a delay on the first pin. Edge took 4.93 seconds to reach 1080p after a pin and 4.77 seconds to reach 720p with blur. Chrome took 0.76 and 0.89 seconds. All four returned to 324p after unpinning. Local fullscreen also expanded the processed source and returned it to the gallery size. The 528-pixel tile checks used 1080p in both browsers.

At 1.5× display density the 312 CSS pixel tile needs 468 physical pixels. Both browsers skipped the compact setting as intended. One initial 16-second Edge test showed 17.71% concealed audio samples. Four repeat Edge calls with a 32-second window, two on each version in reversed order, all measured 0.00%. They kept both cameras on the hardware path at 720p or 1080p. Three repeats still had 4.4 second video gaps, including both patch runs. The audio outlier remains unexplained and the high-density case still incurs the Edge HD delay.

I repeated the staged arrivals with 0.19.1 and 28-second windows. Again the first guest started at time zero and others began six seconds apart. All six calls passed, with zero measured audio concealment to two decimals in the gallery windows. Each row represents one run per browser. These comparisons are sensitive to variations in processor load and the arrival order.

| People | Scheduled final guest start | Last video, Edge | Last video, Chrome | Edge fps | Chrome fps |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 | 12 s | 14.05 s | 14.24 s | 12.30 | 11.48 |
| 6 | 24 s | 27.20 s | 27.05 s | 9.44 | 9.52 |
| 8 | 36 s | 40.20 s | 40.87 s | 7.74 | 7.69 |

### Eight cameras with different numbers of active mics

I repeated the eight-camera stress case on 0.19.1 with 2, 4, 6 and 8 active mics. In each browser eight isolated attendees shared one laptop. All 56 camera paths had to appear. Guests arrived 3.2 seconds apart, cameras started 1.6 seconds apart and the measured gallery window was 32 seconds. Each cell is a single trial. Audio concealment measures samples replaced by the playback system. Connected clients can still have a poor meeting.

| Mics | Audio paths | Edge fps | Chrome fps | Edge CPU cores | Chrome CPU cores | Concealment, Edge / Chrome |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 2 | 14 | 4.66 | 5.09 | 4.60 | 4.50 | 0% / 0% |
| 4 | 28 | 4.33 | 4.34 | 5.33 | 5.19 | 0% / 0% |
| 6 | 42 | Failed | 4.07 | 6.59 | 6.06 | Unavailable / 0% |
| 8 | 56 | 2.75 | 3.01 | 7.76 | 7.75 | 16.23% / 4.30% |

The six-mic Edge call lost connections, ending with 88 of 112 expected endpoints. Two additional six-mic Edge trials retained every connection, with 6.54% and 0% audio concealment and 3.09 and 3.85 displayed fps respectively. The eight-mic repeats stayed connected but suffered severe audio or camera disruptions. The two earlier eight-mic calls on 0.19.0 failed outright. The compact three-person change is inactive in a settled eight-person room. These results illustrate the variability near saturation.

Four additional trials lowered the dense gallery processing ceiling from 10 to 5 fps. With two mics the average 3D engine load fell from 67.9% to 52.9% while average delivered video fell from 4.88 to 4.73 fps. With eight mics the same change gave 23.11% concealment in Chrome and 26.35% in Edge. A lower video cap alone was insufficient to protect the audio. This experiment stays out of the release. The desktop still has to process up to 56 incoming audio paths and 56 outgoing ones. An eight-person call spread across eight computers needs separate testing.

## One hour with six people

An Edge 0.19.0 call ran six mics, two cameras and organizer blur. One viewer pinned and expanded a camera for 20 minutes. Then the organizer shared a simulated screen for 20 minutes. After the share, the last participant reloaded and rejoined for another 20 minutes. All 60 one-minute samples retained all 60 connected endpoints across the lobby and call, 30 active mic paths, 10 cameras and a visible recording notice at every client. All five screen copies were present at the sharing checks. The table reports medians. Camera fps and gaps exclude the screen share.

| Stage | Camera fps | Largest gap per minute | CPU cores | GPU 3D | Private MB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pin and fullscreen | 10.34 | 250 ms | 4.22 | 62.3% | 1,685 |
| Screen share | 7.25 | 609 ms | 5.55 | 68.7% | 2,219 |
| After rejoin | 9.44 | 242 ms | 3.39 | 54.3% | 2,091 |

The first minute with a pin included a 4.82 second camera gap and 0.61% concealed audio samples. The largest camera gap during sharing was 1.73 seconds. The highest private memory sample was 2,268 MB.

The recorded duration was 3,613.355 seconds. Exporting 110,984,072 bytes took 3.05 seconds. The manifest contained no recording pauses. All six mono Opus microphone tracks and the mono mix passed ZIP checks and decoded with FFmpeg. After accounting for offsets, the endpoints were within 52 ms of the recorded end and within 17 ms of each other. This checks timing and nonempty audio. Synthetic tones cannot establish speech clarity.

## Two hours across browser versions

An Edge organizer on 0.19.0 recorded a Chrome guest on 0.17.0. A second Edge guest joined about a minute later using a 375 px viewport. This used local discovery. The organizer toggled the mic every 95 seconds and the camera every 450 seconds. All 12 guest reloads restored the recording notice and enabled mic. The median was 2.17 seconds and the range was 1.87 to 2.46 seconds. No rejoin created a duplicate microphone track.

Every five minutes the test deliberately suspended the recording audio context. It waited for the pause and for automatic resumption. The timing file recorded all 23 interruptions, totaling 23.472 seconds. The take contained 7,178.568 seconds of recorded time. The late microphone started at 64.672 seconds.

The 117,969,626 byte ZIP exported in 1.47 seconds. After ending the call and reloading the page, recovery took 2.05 seconds. The two exports were byte identical. Both passed ZIP checks and decoded to four nonempty mono Opus streams. The maximum end time error was 192 ms and the spread between tracks was 180 ms. The test deleted the temporary recovery copy and checked for an empty list after another reload.

Use `npm run bench:recording-call` with `CHROME_PATH` pointing to Edge, `GUEST_PATH` to Chrome, `GUEST_ROOT` to the 0.17.0 meeting directory, `COLD_GUEST=1`, `RECORDING_SECONDS=7200`, `RECORDING_REJOINS=12`, `RECORDING_INTERRUPT_INTERVAL=300`, `RECORDING_RECOVERY=1` and `RECORDING_ARCHIVE` pointing to a temporary ZIP. Run [the independent decoder](check-archive.py) on both ZIPs with `--participants 3`.

## Public discovery

The published builds ran on GitHub Pages with the public discovery configuration. Each call used two separate browser processes on this laptop and fresh synthetic meeting identities. The times below are from the guest joining to audio playback and the first presented video frame. No discovery socket opened in the guest before Join. The guest counted seven socket opens in each 0.19.0 check. There were 13 opens for the first 0.19.1 guest and seven for each remaining call. The counter can include fallback sockets and does not identify which relay delivered a message.

| Build | Sending browser | Audio | Video |
| --- | --- | ---: | ---: |
| 0.18.0 | Edge | 8.50 s | 13.33 s |
| 0.18.0 | Chrome | 1.24 s | 1.96 s |
| 0.19.0 | Edge, first call | 8.61 s | 13.05 s |
| 0.19.0 | Chrome | 1.12 s | 1.78 s |
| 0.19.0 | Edge | 1.08 s | 5.56 s |
| 0.19.0 | Chrome | 1.05 s | 1.49 s |
| 0.19.1 | Edge, first call | 8.70 s | 13.21 s |
| 0.19.1 | Chrome | 0.99 s | 1.50 s |
| 0.19.1 | Edge | 1.02 s | 5.47 s |
| 0.19.1 | Chrome | 1.00 s | 1.66 s |

All ten connected, displayed at least ten video frames and ended cleanly. This small same-machine sample cannot predict public relay availability over time, restrictive NAT behavior, or camera performance on phones.

## Release checks

The final patch passed 733 unit tests with test concurrency set to two. Edge and Chrome both upgraded from 0.19.0 with the original tab open and a single ordinary navigation. The warm and offline reload checks passed. The recording checks also passed in both browsers, including the notice, mute controls, mono tracks, ZIP, meeting end and cleanup. The Chrome gallery check passed with the new sizing code.
