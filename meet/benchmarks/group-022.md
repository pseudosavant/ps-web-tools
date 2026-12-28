# Room to Meet 0.22.0 gallery and data saver

Chrome 159 ran an isolated local mesh on one Windows laptop. The organizer and first guest used synthetic cameras. Every participant used a synthetic microphone. Each row is one meeting, at 1280 × 800 with a device scale of 1.25. Every participant switched Data saver on and then off within the same call. The instrumented windows were 15 seconds each.

| People | Audio paths | Video paths | Typical received height | Total video kbps | Browser CPU cores | Displayed fps per viewer |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 2 | 2 | 2 | 1080 / 270 / 1080 | 466 / 267 / 431 | 3.02 / 1.38 / 3.15 | 12.1 / 12.0 / 13.4 |
| 4 | 12 | 6 | 720 / 270 / 720 | 1299 / 639 / 1223 | 4.75 / 3.00 / 5.06 | 11.2 / 10.1 / 12.2 |
| 6 | 30 | 10 | 136 / 136 / 136 | 535 / 534 / 530 | 3.72 / 3.43 / 3.58 | 9.7 / 9.1 / 9.1 |
| 8 | 56 | 14 | 120 / 120 / 120 | 673 / 689 / 692 | 5.64 / 5.58 / 5.55 | 8.0 / 7.9 / 8.0 |

Values run from normal to Data saver to restored. All paths were present in all three windows. Reported packet loss rounded to zero. Audio concealment was at most 0.05%. There were two UI timer delays over 100 ms in the four-person Data saver window. The worst displayed frame gap was 1090 ms in the four-person initial gallery. The eight-person gallery took 13.7 seconds for the last camera path to start.

The larger galleries already requested small thumbnails below the Data saver limits. Turning it on made little difference there. The two smaller meetings show a useful reduction in bandwidth and CPU work, in return for detail. Compare the [higher motion and larger tile runs](data-saver.md).

These figures include contention from other tests, including a three-person recording check on the same computer. They are a load test of a complete mesh with two cameras. They do not model eight separate devices or eight simultaneous camera senders. A single browser driving many endpoints shares hardware and can throttle rendering. Neither these frame rates nor the CPU count predict a single participant's experience.

## Repeat

Set `PLAYWRIGHT_PATH`, `CHROME_PATH` and `WS_PATH` as in the [group benchmark](group-call.mjs). The last variable points to the local ws package for simulated discovery. Run in the meet folder.

```powershell
$env:RUNS = '1'
$env:VIEW_WIDTH = '1280'
$env:VIEW_DENSITY = '1.25'
$env:WINDOW_SECONDS = '15'
$env:JOIN_GAP = '1000'
$env:CAMERA_GAP = '1000'
$env:SAVER_COMPARE = '1'
$env:CAMERAS = '2'
foreach ($size in 2, 4, 6, 8) {
  $env:PEOPLE = $size
  $env:MICROPHONES = $size
  npm run bench:group
}
```
