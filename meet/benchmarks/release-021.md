# Room to Meet 0.21.0

## Portable distribution

The [one-command build](portable.md) produced 16,895,450 bytes with the XL model included. A second build from the warm cache with networking disabled in uv matched both files byte for byte. Git tracks the sources and dependency lock. GitHub Releases carries the HTML and checksum. The unlisted Pages deployment still serves the usual smaller shell.

The [portable call test](check-portable.mjs) used real WebRTC with isolated profiles, local simulated discovery, synthetic devices and no public STUN. Both Edge 159 and Chrome 159 ran an organizer and guest on a renamed portable file, plus a guest on the multi-file app at a different origin. Both runs passed camera playback, chat, recording, ZIP download and reopening, a simulated transcription, WebVTT export and a simulated summary. The portable pages needed no additional application files. No provider received audio. No policy violations were detected.

The test verified the embedded model and WebP bytes against disk, ran the framing and archive workers independently, and used the Small model for blur and replacement. Deliberately changing a byte in each of the three segmentation models caused preview to fail and release the camera. Separately, the hosted tests exercised WebGPU XL, rotation, resolution changes and missing models, plus WebGL 2 in a Pixel 7 browser profile.

## Meeting entry and layout

The saved invite moves **Copy guest link** to the first action. A successful save collapses the organizer backup. A failed save or opting out keeps the warning and backup in view. The tests checked organizer downloads, guest-only calendar contents, storage failure, open rooms and a simulated panning software keyboard.

| Chrome layout metric | 0.20.0 | 0.21.0 |
| --- | ---: | ---: |
| Median saved invite content height | 529 px | 373 px |
| Saved invites needing scroll, out of 81 | 36 | 0 |
| Guest copy action below fold, out of 81 | 18 | 0 |
| Toolbar layouts with wrapped labels, out of 108 | 55 | 0 |

The [entry checks](check-entry.mjs) cover nine languages and nine portrait, landscape and desktop sizes from 320 × 568 to 1280 × 800. The toolbar has its own twelve widths. Chrome, Edge and Windows WebKit cleared the toolbar tests. The single file also passed the entry suite on Edge and WebKit. Real iOS and Android keyboards, permission prompts, memory pressure and installation need physical-device checks.

The [capture runner](screens.mjs) covered 69 states on Chrome at 1440 × 900 and 390 × 844 with no clipped buttons or horizontal overflow. The [comparison tool](compare-screens.md) flags stable layout changes and reports live changes separately. A repeat of the initial candidate passed with 136 pairs within tolerance and two live pairs for review. A deliberate phone screenshot swap, wrong dimensions, missing coverage and injected clipping all failed. Comparisons with 0.20.0 flag intentional changes to invites, toolbar spacing and recording controls. The camera picker now waits for the initial GPU check before capture.

## Recording and recovery

The recording list and post-call action show duration, microphone count and recovery status. A downloaded mix can still leave separate tracks only in memory. A single new take gets one prominent warning. Recovery scans run in order so simultaneous requests on exit cannot hide an otherwise valid copy. A loaded recording remains usable when a recovery copy expires.

The [library check](check-recording-library.mjs) used three generated recordings and 36 language and width combinations. Reload found both saved copies. The restored three-second sample decoded to 2.9995 seconds. Simulated expiry cleared the unopened copy while preserving loaded audio. The [three-person call test](check-recording.mjs) covered mute, late joining, recording notices, separate microphone tracks, mix and ZIP playback, deletion and both provider adapters with local fixtures.

## Camera startup

Each device reports elapsed times since its own join. Compare intervals within each device. No names, raw reports, browser identifiers, media, URLs or synchronized timestamps are added to the startup fields. In a group, the first camera sent and the first camera played can belong to different connections.

- **Sender.** Camera opened means an input exists. A camera already open at Join gets zero. Outgoing enabled is when the first camera publication becomes active. The first observed encode and send counters are upper bounds. A single sender is sampled at most 30 times with increasing spacing. Sampling stops after a send, a hidden tab, track replacement, an error or exit.
- **Viewer.** The first remote camera to play supplies the attachment and first loaded frame times. When available, a video frame callback supplies receive and presentation times for the same displayed frame. That frame may follow the first loaded frame. Presentation is submission to the compositor. These observations do not identify the contents of a black frame or measure one-way network latency.

### Windows Edge experiment

The [encoder test](encoder-start.mjs) used a 1080p synthetic camera and two loopback connections on the same laptop. Each row is one observation in order, in milliseconds. No discovery, effects, STUN or external network were involved. The first row includes cold browser initialization. A 75 ms sampling interval can put an observation after the frame callback.

| Edge 159 | Construct both connections | Configure to first encode observed | Configure to first frame displayed |
| --- | ---: | ---: | ---: |
| Hardware H.264, first | 9,026 | 4,953 | 5,035 |
| Hardware H.264, second | 2 | 5,339 | 5,404 |
| Software VP8, warm | 3 | 159 | 149 |

Edge reported Media Foundation and AMDh264Encoder for H.264 and libvpx for VP8. The second H.264 result isolates a substantial wait even after WebRTC was warm. These startup results cannot establish sustained quality, battery use or a preferred codec. The hardware preference and quick camera restart path stay in place.

The [preparation probe](cold-start.mjs) tested no hint, the existing WebCodecs query and a WebRTC H.264 Media Capabilities query. Each had two fresh Edge processes and an 800 ms preview. The first constructor took 6,021 to 6,058 ms and the second 3,004 to 3,014 ms across all six runs. The alternate hint offered no clear win. See [earlier encoder traces](edge-restart.md) for additional evidence and limitations.

## Background work

In [the visibility benchmark](hidden-work.md), an unseen camera preview dropped from 91 to 15 submissions in both browsers over 3.1 seconds. An active viewer restored the normal rate. Required connection checks continued. Seven synthetic microphone tracks and the mix had signal in all 2,056 measured interior windows across the two browsers. This measures avoided work with simulated visibility. Battery savings and mobile operating system suspension remain unmeasured.

## Repeat

From `meet`, point `PLAYWRIGHT_PATH` at Playwright and `CHROME_PATH` at the browser executable. Use separate shells for the experiments to keep settings isolated.

```powershell
npm test
npm run test:call
npm run test:recording
npm run test:library
npm run test:background
npm run test:framing
npm run bench:gallery
$env:UPDATE_FROM = '0.20.0'
npm run test:update
```

```powershell
$env:RUNS = '2'
$env:PREVIEW_MS = '800'
$env:HINTS = 'none,current,capabilities'
npm run bench:cold
$env:ENCODERS = 'h264,h264,vp8'
npm run bench:encoder
```
