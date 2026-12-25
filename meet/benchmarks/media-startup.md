# Camera startup and repeated mic changes in 0.17.0

Room to Meet now checks whether the outgoing limits and negotiated codec actually changed before asking a browser to configure its encoder again. Turning a mic off and back on used to interrupt a working camera. On this Edge installation, a redundant update could cost over four seconds. Repeated writes could stack up.

The checks retain the camera's existing hardware preference, 30 fps maximum and bitrate recovery. A real cap change, lost browser settings or a change to the negotiated codec list still requires review. An explicit retry for a stuck thumbnail can still write the settings again. No device is kept open for faster restarts. No peer connection, relay or media publication is started early.

## How to read the results

These tests ran on one Windows Ryzen 5 5500U laptop with integrated Radeon graphics, Edge 159.0.4402.78 and Chrome 159.0.8154.113. All media was synthetic. Local calls used different Playwright profiles, simulated discovery and no external ICE servers. Both versions used the default camera settings. Timing in the table is the median in milliseconds. Columns refer to the browser sending the camera.

The first comparison used two groups of five calls per browser and version. Each group started a new browser, then reused its process with fresh profiles. The order was reversed for the second group. The organizer started a mic and camera before the guest joined. The test muted and unmuted the mic, then immediately stopped and restarted the camera. It switched to a second synthetic camera and shared a fake screen.

| Action | Edge 0.16.0 | Edge 0.17.0 | Chrome 0.16.0 | Chrome 0.17.0 |
| --- | ---: | ---: | ---: | ---: |
| Join to audio playback | 778 | 801 | 687 | 650 |
| Join to first camera frame | 5,574 | 5,500 | 1,075 | 1,058 |
| Mute to remote audio removal | 20 | 21 | 22 | 22 |
| Unmute to audio playback | 67 | 65 | 71 | 66 |
| Camera off to remote tile clearing | 4,193 | 31 | 163 | 30 |
| Camera on to first frame | 8,994 | 4,855 | 863 | 788 |
| Different camera attached to sender | 581 | 546 | 549 | 484 |
| Next remote frame after switching | 614 | 602 | 673 | 583 |
| Start share to first screen frame | 209 | 207 | 212 | 221 |
| Stop share to remote tile removal | 46 | 49 | 45 | 46 |

Excluding the first call of each process left eight warm calls per version per browser. Warm Edge audio took 763 ms before and 762 ms after. First frames took 5,555 and 5,475 ms. Warm Chrome audio took 669 and 650 ms. First frames took 1,065 and 1,058 ms. The two fresh Edge starts on the release candidate took 14,211 and 14,242 ms to present a frame.

The tests check that the original input and the outgoing copy end on stop. The remote element taking time to clear does not demonstrate that capture continued. Audio time uses the media element's `playing` event. A separate check looks for positive received audio energy after unmute. Frame time uses `requestVideoFrameCallback`. A presented frame does not prove that every pixel was correct or that the newly selected camera had already replaced every buffered frame. Switching must retain the receiving element and stream.

### Video while muting

Eight more calls per version per browser waited 12 seconds before mute and observed another 12 seconds after unmute. The measurement is the largest interval between remote camera frame callbacks crossing or inside that window, including the first following frame.

| Browser | Median largest gap before | Median largest gap after | Worst gap after |
| --- | ---: | ---: | ---: |
| Edge | 8,572 ms | 92 ms | 4,432 ms |
| Chrome | 575 ms | 192 ms | 349 ms |

Three of the eight updated Edge calls still saw a gap above four seconds. A trace showed a real change between negotiated H.264 profiles could take that long. The app retains that one-time [low bitrate recovery](hd/STUDY23.md) when a constrained encoder is producing coarse video despite bandwidth headroom. Rebuilding a camera or returning from a thumbnail to full resolution can still take time. With a pause after the mic change, Edge camera restarts were similar at 4,879 and 4,854 ms. Avoiding an unnecessary restart was the largest win.

### Separate browser processes

Four calls per direction per version started a new guest process each time. These complete the 88 calls in the comparison. The 0.17.0 figures above and below were taken before adding the separate cleanup of idle receivers. These short scenarios do not reach its six-slot threshold.

| Sender to receiver | First audio before / after | First frame before / after |
| --- | ---: | ---: |
| Edge to Chrome | 5,655 / 5,871 ms | 10,221 / 10,394 ms |
| Chrome to Edge | 11,844 / 11,853 ms | 12,327 / 12,425 ms |

There was no consistent improvement in a cold join. The native WebRTC constructor can block for seconds on Windows. The time until the next local frame is a different measurement from the time until a remote camera plays.

Open **People > Connections > Startup timing**. The panel separates remote audio, camera and shared screen playback. It measures the stream attachment for the first camera to play, even if a different camera attached first. Notes appear for delays of one second or longer in native connection creation or from attaching that camera to playback. The second interval can include encoding, delivery and decoding. It cannot establish which device caused the delay. Only bounded, rounded times enter the optional saved report. The original first-playback field remains available for comparisons.

## Repeated microphone changes

A separate experiment kept the camera running and alternated mic toggles by the host, by both people together and by the guest. Each 105-round test used a new browser process for the guest. Both sides had to resume playback. The comparison below isolates cleanup on top of the encoder fix. The two endpoints were Edge and Chrome, once in each direction.

The browser can retain inactive audio and video transceivers after a track ends. A [previously sending slot cannot be reused by addTrack](https://www.w3.org/TR/webrtc/#dom-rtcpeerconnection-addtrack). Room to Meet tracks slots that received remote media. It only retires them with a stable answer, inactive negotiated direction, receive-only local direction and no sender track. This preserves unassigned slots and active senders. Stopping them can prompt another negotiation, so cleanup happens in batches.

| Cleanup | Median unmute, Chrome host | Median unmute, Edge host | Final idle slots per endpoint |
| --- | ---: | ---: | ---: |
| Disabled | 146 ms | 155 ms | 70 |
| After three idle slots | 79 ms | 78 ms | 0 |
| After six idle slots | 78 ms | 79 ms | 4 |

The release uses six to keep extra negotiations out of short calls. The six-slot runs peaked at seven total transceivers per endpoint. Their slowest unmute events took 142 ms and 3,609 ms respectively. A shorter median does not guarantee every restart will be quick.

## Local camera adjustments

With automatic contrast and white balance, the first color worker now starts while the camera produces its first frame. It receives no frames until the camera is ready. A canceled request shuts down the worker. A failed first renderer can still fall back. Blur and replacement continue to wait for their protected output.

Each row used 20 pairs of fresh synthetic camera captures and workers at 1080p, alternating order. The trial kept all other modules fixed and changed only `background-effects.js`. The measurement runs from requesting the device to local playback. The test verified 10 additional frames per run. The new order won 159 of 160 pairs.

| Browser | Renderer | Adjustments | Before | After |
| --- | --- | --- | ---: | ---: |
| Edge | WebGPU | Color | 532 ms | 432 ms |
| Edge | WebGPU | Color and grain | 373 ms | 285 ms |
| Edge | WebGL 2 | Color | 189 ms | 148 ms |
| Edge | WebGL 2 | Color and grain | 190 ms | 156 ms |
| Chrome | WebGPU | Color | 469 ms | 379 ms |
| Chrome | WebGPU | Color and grain | 338 ms | 253 ms |
| Chrome | WebGL 2 | Color | 177 ms | 141 ms |
| Chrome | WebGL 2 | Color and grain | 183 ms | 141 ms |

The color and grain configurations ran in separate blocks. Compare before and after in the same row. Browser caches, driver state and fake input pacing can differ between blocks. These results do not measure sustained GPU power use or physical camera startup.

## Longer calls

I ran the release code with an Edge organizer and Chrome guest for 31 minutes 47 seconds. With Chrome organizing and Edge receiving, the second call took 26 minutes 49 seconds. The browsers ran in separate processes on the same machine. Each call completed 30 cycles. Every cycle included 22 seconds of playback on each side of a mic toggle, a camera restart, a switch between synthetic cameras and a screen share. I also changed automatic contrast, resized the guest window, exchanged chat messages and reloaded the guest after every sixth cycle.

| Check | Edge sending | Chrome sending |
| --- | ---: | ---: |
| Successful guest reloads | 5 of 5 | 5 of 5 |
| Hardware H.264 checkpoints | 30 of 30 | 30 of 30 |
| 1080p checkpoints | 28 of 30 | 30 of 30 |
| Median largest gap around mic change | 83 ms | 83 ms |
| Worst gap around mic change | 8,780 ms | 317 ms |
| Median camera restart | 4,960 ms | 781 ms |
| Worst wait for next frame after source change | 7,268 ms | 777 ms |
| Median screen start | 255 ms | 210 ms |

These are samples after screen sharing stopped. They do not establish continuous 1080p30. The synthetic camera often sent about 20 fps. Edge briefly reported 540p and 810p before returning to 1080p. Two samples had just one remote frame callback in the prior three seconds. An early first frame can precede another stall during a source switch. The long run did not isolate the cause of the 8.78 second gap. Both runs finished with all synthetic inputs stopped. No second machine, physical camera, cellular link or iPhone was tested.

In a separate layout check, I opened the startup panel in all nine languages at 320, 375, 540 and 1280 CSS pixels. The panel and document fit horizontally. I checked that the saved report included the separate rounded camera and audio timings.

## Release checks

The Node suite passed all 702 tests. Edge and Chrome passed the call, recording, background, framing, grain and shader checks. I repeated the 105-round mic test in both directions using the final runner. Both finished with four inactive transceivers on each endpoint. A 0.16.0 guest completed 30 rounds with each updated browser.

The rejoin runner locks controlled rooms and reloads a previously admitted guest. With one synthetic 360p camera in the same process, returning to playback took 4,979 to 5,126 ms across the three room modes in Edge and 794 to 1,143 ms in Chrome. With 140 ms added to each simulated relay response and event, the ranges were 5,120 to 5,370 ms and 1,181 to 1,767 ms. Each browser passed removal and rejoin with both current and 0.16.0 guests.

Edge and Chrome passed the local upgrade checks from 0.7.0 through 0.16.0 and three additional upgrades with a pending model request from 0.16.0. Playwright Firefox and WebKit each passed two ordinary upgrades from 0.16.0. The check also tries a simulated subsequent release, warm reload and offline reload.

## Repeat the tests

Run these in `meet/` using an installed Playwright package. Set `PLAYWRIGHT_PATH` to the package and `CHROME_PATH` to the Edge or Chrome executable when they are outside the normal search paths. The join runner replaces screen capture with a synthetic source. It never requests the actual desktop. Run the scenarios in fresh shells or clear the overrides between them.

```powershell
$env:MODES = 'automatic'
$env:RUNS = '5'
npm run bench:media
$env:MEDIA_WATCH_MS = '12000'
$env:RUNS = '4'
npm run bench:media
```

Use `MEETING_ROOT` to test a previous checkout of the tool with the current runner. For example, extract the `meet` directory from commit `66990b2` to compare with 0.16.0. Set `COLD_GUEST=1` and `GUEST_PATH` to the other browser executable for cross-browser tests. Set `MEDIA_TRACE=1` for a timeline of input, control and playback events.

```powershell
$env:MODES = 'automatic'
$env:RUNS = '1'
$env:MIC_CYCLES = '105'
npm run bench:media
```

The mic test reports both browsers' media section and transceiver counts. It checks the active microphone, audio playback, outgoing tracks and continued camera playback. The final receiver counts depend on how the two sides time their offers.

```powershell
$env:RUNS = '20'
$env:EFFECT_BASE = 'C:\path\to\previous\meet\background-effects.js'
npm run bench:effect-startup
```

Omit `EFFECT_BASE` for the current code alone. The renderer test skips unsupported backends and requires 1080p synthetic video. Run [rejoin and removal checks](call-reliability.md) separately.
