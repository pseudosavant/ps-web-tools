# Windows camera startup in Room to Meet 0.18.0

## Results

A stopped camera on Windows Edge can reuse its sender for up to 12 seconds. Turning the camera off still stops the physical input, the effects pipeline and every outgoing copy. The meeting announces that video is off immediately. Only an already published camera with a selected hardware preference is eligible. A viewer who stops receiving video, leaves or loses permission releases the sender. A failed replacement falls back to a new publication. Normal startup after a longer pause is unchanged.

These tests ran with fake devices, local signaling and real WebRTC on one Windows Ryzen 5 5500U laptop. They compare [0.17.0](https://github.com/pseudosavant/ps-web-tools/commit/13972bf) with the reuse experiment. The guest restarted the remote display after each stop. The timer starts at the sender's camera button click. Times are medians in milliseconds. The pause is in addition to 350 ms allowed for in-flight work. Each cell includes three calls except for the four updated short-pause Edge calls.

| Sending browser | Pause | First frame before | First with reuse | Sixth before | Sixth with reuse |
| --- | ---: | ---: | ---: | ---: | ---: |
| Edge 159 | 1.5 s | 5,093 | 604 | 5,273 | 694 |
| Edge 159 | 5 s | 5,543 | 1,810 | 5,843 | 3,175 |
| Edge 159 | 13 s | 5,245 | 5,362 | 5,474 | 5,555 |
| Chrome 159 | 1.5 s | 863 | 763 | 1,093 | 842 |
| Chrome 159 | 5 s | 1,112 | 1,422 | 1,343 | 1,742 |

Chrome's results were mixed. Only the Windows Edge change ships. Thirteen seconds is beyond the reuse interval. The samples are small and the machine was also running other work. The results do not establish a speedup for every system.

The test checks that the original input and publication tracks end, the remote video detaches and the browser reports no increase in encoded frames during the measured pause. A callback can include buffered video. An initial test that expected six new encoded frames exactly at callback six failed. The runner now checks for six new encoded frames independently after a further 800 ms. The short-pause repeat reported hardware encoding at 1080p in all four calls. This does not establish sustained frame rate or pixel accuracy.

## Isolating the delay

The [encoder probe](encoder-start.mjs) uses a single page with one local capture, two peer connections per copy and no app code. On a traced Edge run, the native media service spent 4,443 ms in `MojoVideoEncodeAcceleratorService::Initialize` inside a 4,448 ms encoding startup. Other calls included 4,696 ms and 4,651 ms in the same service. One took 9,418 ms. The encoder reported Media Foundation and AMDh264Encoder. Software VP8 had a first frame at 421 ms in that run. These measurements cannot identify which part of Edge, Windows or the driver caused the delay.

In two warm 1080p trials with three simultaneous hardware senders each, the last preview took 13,262 and 13,535 ms in Edge. Chrome reached all three at 1,214 and 1,775 ms. Each browser ran its own separate process. All six senders in each browser reported hardware H.264. The camera source, machine and loopback link were shared. This is an expensive case for group meetings. The quick restart optimization cannot shorten the first hardware startup.

## Repeat

From the meet directory, set `CHROME_PATH` to a Chromium browser executable and `PLAYWRIGHT_PATH` to an existing Playwright installation. Use `MEETING_ROOT` to test an extracted baseline with the current runner. The encoder probe is independent of the app.

```powershell
$env:MODES = 'automatic'
$env:RUNS = '4'
$env:CAMERA_PAUSE_MS = '1500'
npm run bench:media
$env:ENCODERS = 'choose,choose,choose,default,choose'
$env:COPIES = '3'
npm run bench:encoder
```

For tracing, set `ENCODER_TRACE=1` and use one copy. The probe reports event names and durations. Tracing itself adds overhead.
