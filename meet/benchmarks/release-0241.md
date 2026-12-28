# Room to Meet 0.24.1

## What's changed

- A new participant can join a settled thumbnail gallery without making every existing camera briefly process an HD image. In the [seven-person tests](group-0241.md), 8 of 8 source previews expanded unnecessarily before the change. Afterward 0 of 12 expanded in completed trials. One Edge run timed out before the last participant could join. Pinning and local fullscreen still restore more detail.
- Leaving an active call keeps **Rejoin**. After the organizer ends it, **Back to home** comes first. An organizer can restart the meeting. A guest can reuse the invite from the device preview without connecting or opening the camera. The latest unsaved recording stays above these actions.
- The phone file panel puts the recipient next to its label when space allows. With one short incoming offer at 390 × 844, the full **Offer files** button now fits.

## Recovery after an interruption

The [same outage check](check-outages.mjs) used for [0.22.0](release-022.md) kept the selected tile, pin and fullscreen view in all eight runs. Values below measure seconds until playback after restoring the connection and dispatching an online event. These were synthetic calls on one laptop using local discovery. Each cell represents one interruption.

| Browser | 2 s outage | 5 s | 15 s | 30 s | 60 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chrome 159 | 0.073 | 0.295 | 1.693 | 1.426 | 1.330 |
| Edge 159 | untested | untested | 5.450 | 5.693 | 5.605 |

## Recording endurance

A [two-hour call](recording-call.mjs) ran while the releases were being prepared. It used a 0.22.0 candidate in Chrome with an older 0.21.0 guest in Edge, plus a late participant in a phone-sized viewport. All devices were synthetic. This tested cross-version continuity. The full two hours were not run on the final build.

- The guest reloaded and resumed 12 times. Return to the live notice took 1.78 to 11.72 seconds. The organizer's microphone and camera were toggled throughout.
- The audio context was deliberately suspended 23 times. All 23 pauses were recorded as gaps, totaling 24.459 seconds. The recorded duration was 1:59:35.859.
- Export took 1,255 ms and recovery took 1,405 ms. The original and recovered 117,864,576-byte ZIPs matched byte for byte. CRC checks passed. FFmpeg decoded the mix and all three individual mono 48 kHz Opus tracks without errors. After adding each track's start offset, the four decoded ends were within 31 ms of one another. They were 214 to 245 ms longer than the timing manifest after two hours.
- A separate upgrade test used those exact files to populate an isolated 0.22.0 recovery store with 9,568 chunks. After restarting the browser, 0.24.1 restored the recording in 1,402 ms and exported an identical ZIP. Deleting it took 4,087 ms. A further restart confirmed both stores were empty.

## Release checks

- 780 automated tests passed. Chrome checked devices, media, file offers, zoom, chat, recording, archives, removal and rejoining. Edge tested calls, recording, automatic framing, camera settings, effects and 16 GPU comparison cases.
- Chrome and Playwright WebKit each upgraded from 0.21.0, 0.22.0, 0.23.0 and 0.24.0 in a single navigation with an earlier tab open. Warm and offline reloads passed. The installed WebKit engine cannot substitute for testing a physical iPhone.
- Two Chrome captures covered 76 states at 1440 × 900 and 390 × 844. Both sets had zero measured clipping or horizontal overflow. Of 152 repeat comparisons, 150 passed automatically. Phone views of Connections and Gallery showed changes in live readings, the synthetic camera pattern and join notification. Both were reviewed visually. The earlier 0.21.0 screenshots differ on Audio, Display, the meeting outcome and the longer transcript and summary dialogs. The new meeting archive and its warning account for the extra scroll.
- The [portable file](portable.md) is 16,990,055 bytes, or 11,769,195 bytes at gzip level 6. An offline rebuild produced identical bytes. Chrome and Edge exercised the portable meeting and checked for unexpected asset requests. WebKit also passed the portable entry checks. The cloud transcription tests used simulated responses.

See [0.24.0](release-024.md) for meeting archives and [0.23.0](release-023.md) for screen sharing, chat and file transfers.
