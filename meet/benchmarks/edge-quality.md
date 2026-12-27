# Edge H.264 quality and mid-call freezes

**Keep the existing recovery for now.** It can cause a visible pause on this Windows laptop. Removing the retry left fine detail visibly undersupplied in the measurements. An alternative initial bitrate improved image fidelity in isolation but interrupted video during microphone changes. The alternative is confined to the local test harness.

## Separating startup from later freezes

The [startup study](edge-restart.md) traced a long initial hardware encoder delay. I also saw gaps after both people were already talking. To find them I ran six additional two-person calls in Edge 159, three on 0.17.0 and three on 0.19.0. Each had two synthetic cameras, two microphones, two 1280 × 800 windows and 49 seconds of measured gallery time. Both contexts ran in one fresh browser on the Ryzen 5 5500U. The trace recorded camera sizes, callback gaps, sender settings and the existing statistics polls.

* Two calls per version had at least one long gap. Each of those four calls showed a temporary 2.2 Mbps cap, an H.264 configuration change and a return to the 3.5 Mbps cap. The largest frame interval per affected call ranged from 4.38 to 4.63 seconds.
* In one 0.17.0 call, both sources changed from 1080p to 720p without a gap longer than 200 ms. A source size change alone did not explain the observed pauses.
* The [existing repair](hd/STUDY23.md) only tries a different negotiated H.264 profile when several measurements indicate a starved HD encoder with spare bandwidth. A still picture producing few bytes is insufficient. When two encoders share the GPU service, it is possible to see longer gaps. The original 8.70 second outlier had no detailed trace.

## Testing a different starting rate

The [isolated probe](hd/edge-quality.mjs) exercises two local peer connections, a moving monochrome 1080p30 test pattern and the hardware H.264 path. It compares the current profile retry with setting a lower cap temporarily, leaving the original encoder alone, and a Chromium-specific `x-google-start-bitrate` experiment. The latter changes only an in-memory test answer on the sending side. This hint can reset the browser's bandwidth estimate. [WebRTC bitrate configurator](https://webrtc.googlesource.com/src/+/HEAD/call/rtp_bitrate_configurator.h)

A 90-frame loop has a separate marker across the top. The probe compares received frames with known source pixels for the same frame number. It samples every fifth presentation, covers eight horizontal strips outside the marker and takes every fourth pixel. It maps the monochrome canvas values to the source luma range. The score is PSNR on the 219-level range. Each valid frame ID contributes once per window. A higher score means smaller pixel error for the sampled pattern. Different IDs can arrive in different runs. This test does not measure skin tones, camera noise, segmentation, or how a person perceives a natural scene.

I ran three trials per condition. The second six ran in reverse order. Each row gives medians. The first-frame clock starts before negotiating two already constructed local peer connections. The gap covers the 8.5 second transition. All other columns cover the following 6.1 seconds. The bitrate ceiling remained 3.5 Mbps outside the temporary steps.

| Condition | First frame | Largest transition gap | Sent kbps | Encoded fps | H.264 QP | PSNR |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Leave the encoder alone | 4.40 s | 67 ms | 304 | 29.99 | 45.20 | 32.55 dB |
| Temporary 2.2 Mbps cap | 4.43 s | 83 ms | 300 | 30.15 | 45.18 | 32.61 dB |
| Cap and switch H.264 profile | 4.44 s | 4,348 ms | 2,203 | 29.99 | 33.35 | 37.21 dB |
| Start at 800 kbps | 4.42 s | 83 ms | 799 | 29.99 | 39.45 | 34.65 dB |
| Start at 1.4 Mbps | 4.42 s | 83 ms | 1,403 | 30.10 | 36.75 | 35.74 dB |
| Start at 2.2 Mbps | 4.46 s | 84 ms | 2,203 | 29.99 | 34.19 | 36.79 dB |

All paths reported hardware H.264 at 1080p. The 30 fps cap applies throughout. A frame at a sample boundary can push a short measurement slightly above 30. In the final two rounds I compared only frame IDs that appeared in both the control and the profile-switch test. The respective gains were 4.66 dB over 12 common IDs and 4.58 dB over 13 IDs. The 2.2 Mbps initial hint gained 4.24 and 4.02 dB over seven shared IDs in each round. These are small samples of a single artificial pattern. None of the six options materially improved the first frame.

## Integrated call tests

I then repeated the experiment inside the real 0.19.0 app with both people in separate contexts. These tests used the same moving pattern with the default camera adjustments. Local signaling and synthetic devices kept all media on the test computer. The direct rate hint is an experimental test injection and never appears in the published application.

In the first six calls with one sender, two controls and two 1.4 Mbps trials all had 4.37 to 4.63 second video gaps. Two 2.2 Mbps trials had gaps of 100 and 117 ms. This early result did not hold across a full meeting.

* **One-time hint.** In two further 2.2 Mbps trials one still needed recovery. Both had a 4.45 to 4.53 second gap when the sender turned the mic off and back on. Neither control exceeded 84 ms across the microphone tests. The new configuration had disappeared from the renegotiated codec list.
* **Retained hint.** I kept the initial rate in later test negotiations. In four single-camera trials the first gallery had 100 to 150 ms maximum gaps. The viewer's mic change then caused repeated interruptions. The first trial reset the callback counter when the stream changed. I fixed the measurement to carry the last presentation time forward across a replaced stream for the same tile. The following three trials measured gaps of 9.23, 9.31 and 9.41 seconds. One of two simultaneous-camera trials reached 14.61 seconds. The other had not yet presented a new frame when the check finished. Both controls stayed at or below 100 ms during mic changes.
* **Packet loss from camera startup.** Eight more calls covered two restricted conditions with two controls and two 2.2 Mbps trials per condition. I applied the restriction to the viewer before enabling the camera. The initial round trip estimates were 88 to 100 ms in the first restricted samples, compared with 1 to 2 ms locally. After a 20 second restricted sample, I removed the restriction and measured another 20 seconds.

| Viewer restriction | Median measured RTP loss, control / hint | Median camera fps, control / hint | Height, control / hint | Fps after recovery, control / hint |
| --- | ---: | ---: | ---: | ---: |
| 95,000 B/s down and 2% requested loss | 1.61% / 1.53% | 26.83 / 24.51 | 1080 / 1080 | 28.14 / 28.28 |
| 250,000 B/s down and 9% requested loss | 7.59% / 7.59% | 20.66 / 20.19 | 540 / 360 | 25.95 / 19.91 |

Both conditions had 40 ms of added latency, 125,000 B/s up and a queue of 50 packets. The measurement covers audio and video. The browser's initial audio-only bandwidth estimate was around 300 kbps on both fast and restricted links in several samples. There is little evidence here for guessing an aggressive camera starting rate.

## Repeat

Set `CHROME_PATH` to Edge, `PLAYWRIGHT_PATH` to Playwright and `WS_PATH` to the local ws package as in [the group instructions](group-method.md). Use a fresh temporary folder for these synthetic files.

```powershell
ffmpeg -v error -f lavfi -i 'testsrc2=size=1920x1080:rate=30,format=yuv420p,hue=s=0,noise=c0s=5:c0f=u:c0_seed=84' -frames:v 90 -threads 1 -pix_fmt yuv420p -f yuv4mpegpipe "$lab\mono-pattern.y4m"
$env:TEST_CAMERA = "$lab\mono-numbered.y4m"
python -B benchmarks/hd/fresh18.py "$lab\mono-pattern.y4m" $env:TEST_CAMERA
$env:BY_FRAME = 1
node benchmarks/hd/edge-quality.mjs steady switch cap start800 start1400 start2200
$env:PEOPLE = 2
$env:CAMERAS = 1
$env:VIEW_WIDTH = 1280
$env:WINDOW_SECONDS = 27
$env:RECOVERY23 = 1
$env:GROUP_TRACE = 1
$env:MIC_RENEGOTIATE = 1
$env:START_KBPS = 2200
$env:RETAIN_RATE = 1
npm run bench:group
```

Use `START_KBPS=0` for the control and `RETAIN_RATE=0` for the one-time test. For the startup network tests set `MIC_RENEGOTIATE=0`, `WINDOW_SECONDS=20`, `EARLY_LOSS=1`, `DOWN_BYTES` and `LOSS` as in the table. For the original freeze traces, omit the artificial file, hint, mic and network options, set `CAMERAS=2` and `WINDOW_SECONDS=49`, and keep `GROUP_TRACE=1`.
