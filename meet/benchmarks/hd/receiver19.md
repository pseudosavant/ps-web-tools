# Where does a frame go after decode?

[receiver19.mjs](receiver19.mjs) keeps one WebRTC video track, decoder and video element running through four presentation sizes. The two sizes are 1920 × 1080 and 480 × 270 CSS pixels in a 1920 × 1080 browser viewport. Only the video element size changes. A full-size 720p source is upscaled. The browser is headless. Visibility checks cover the page and viewport. These measurements cannot verify physical monitor scanout.

## Local run

Use the [lab setup](STUDY17.md#reproduction) in `meet/`. Set `PLAYWRIGHT_PATH` to the local Playwright package and `CHROME_PATH` to the Edge executable. Set `TEST_CAMERA` to a permitted progressive 1920 × 1080, 30 fps Y4M loop outside the repository. The launcher uses a fresh browser, a fake camera and no microphone. It supplies the browser modules from disk via intercepted loopback requests. It does not start a server, join a meeting or configure any discovery or ICE servers.

~~~powershell
node --test benchmarks/hd/receiver19.test.mjs
$env:RECEIVER19 = 'adaptive'
$env:HEIGHT19 = '1080'
$env:BLUR19 = 'low'
$env:REVERSE19 = '0'
$env:WINDOWS19 = '3'
$env:WINDOW19_MS = '10000'
node benchmarks/hd/receiver19.mjs
~~~

| RECEIVER19 | Sender |
| --- | --- |
| raw | 1080p camera control without an effect |
| small | WebGPU with a fixed 448 × 256 mask and pinned 1080p output |
| xl | WebGPU with a fixed 1280 × 768 mask and pinned 1080p output |
| xl1024 | WebGPU with a fixed 1024 × 640 XL mask and pinned 1080p output |
| prototype | The full 1280 × 768 longXL18 prototype on the same pinned input and output. Requires the beta 17 Git object |
| adaptive | Live WebGPU renderer with XL detail requested. No mask or output pin. Set HEIGHT19 to 1080 or 720 |

Use `BLUR19=very-low`, `low` or `very-high` for effects. The 1080p pin in the fixed controls is a lab-only substitution. The adaptive run allows the renderer to adapt to local frame delivery. This harness uses VP8 with the normal camera bitrate ceiling, a 30 fps maximum and a resolution preference. It omits the meeting UI, sender pressure feedback and multi-peer adaptation.

Each block warms up for two seconds, then records three 10-second windows by default. For a quick smoke test set `WINDOWS19=1` and `WINDOW19_MS=3000`. For measured comparisons run one trial at a time. Run raw then XL, then repeat XL then raw with `REVERSE19=1`. This reverses the full, small, small, full presentation order. Repeat the same design for the other contrasts. Use the same recording and browser. Preserve each result separately.

## Read the JSON

- Check process success, `sender.valid` and every window's `valid` first. A hidden page, offscreen video, missing callbacks or unexpected dimensions fail the run.
- `sender.packedXL` records support. `sender.masks` gives the actual mask width at the start and after each presented change. `sender.outputs` tracks preview dimensions. Sender time starts on arrival of the receiver's start message. Receiver `at` gives the window start in ms from sending that message. Allow for data channel delay.
- `hd` means the RTP dimensions at both ends of the window and every observed frame were 1920 × 1080. Adaptive runs requesting 1080p can return valid 720p or mixed windows. Report those separately. Inspect `rtpSizes` and callback counts by `frameSizes`. These are samples. Shorter changes can escape observation.
- Compare `receivedFps` and `decodedFps` over the RTP report interval `rtpMs` with `displayedFps` over the playback interval `ms`. The latter uses total video frames less playback drops. `presentedFps` is a separate estimate from compositor submission counters. `missed` counts skipped JavaScript callbacks. A skipped callback need not imply a dropped picture.
- `decoder` and `efficient` may be unavailable. `decodeMs` and `jitterMs` are means per decoded frame and per jitter buffer emission. `gap95` and `stalls` use expected display times between observed callbacks. A stall is at least 100 ms. `receiveToDisplay95` covers packet reception to expected display where exposed. None of these measures camera-to-glass latency.

## Optional split run

Use two trusted, authorized computers on the same private network. Configure identical code and test settings. Only the sender needs the approved demo recording. The sender transmits that recording to the peer. Each side can see connection information about the other. Use private interactive terminals with no transcript. Pairing text is compressed, readable session information with temporary credentials. Transfer it only over an authenticated private channel to the intended peer. Never paste pairing text from someone else or include it in reports.

1. Start `node benchmarks/hd/receiver19.mjs --receiver` on the receiving computer.
2. Start `node benchmarks/hd/receiver19.mjs --sender` on the sending computer. Copy its private offer into the receiver prompt.
3. Copy the receiver's private answer into the sender prompt. Each prompt times out after two minutes. Clear temporary clipboard contents and terminal scrollback.
4. Keep both JSON results. The sender reports its effect timeline and the receiver reports presentation windows. Pairing time can warm the model before measurement. Report split runs separately from local results.

This path requires direct connectivity between the two browsers. Network isolation, local name resolution or firewall rules can prevent pairing. There is no relay fallback. A failed pairing provides no performance result.
