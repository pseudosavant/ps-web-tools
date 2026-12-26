# Group gallery and file updates

Pinning a camera now moves that tile first. The other participants are already in the right order. Switching the pin moves the two affected tiles. Browsers with `moveBefore` keep the moving tile connected during the change. The ordinary insertion path still works on other browsers.

A camera resolution change updates its own metrics. Screen shares also request a layout pass because their shape affects the grid. Measured outgoing dimensions take priority over the preview. When the local camera has no viewers yet, the label can still follow rotation. Tile fullscreen only needs periodic metric updates for the visible video. Switching away from the tab cancels pending speaker switches and skips periodic label and highlight changes. The app refreshes from the current meeting state on return.

The framing controller measures a crop again after changes to the source, playback or tile size. A speaking highlight alone can select a new person without measuring the gallery again. This leaves the detector, sampling cadence and movement controller unchanged.

## Operations in the meeting view

The baseline is [0.17.0](https://github.com/pseudosavant/ps-web-tools/commit/13972bf7a77c292231bbc06fe7b0604bb5e9ba21). The [gallery fixture](gallery-work.mjs) loads the meeting HTML, styles and call view at 1400 × 1000. Each video plays the same synthetic canvas stream. The framing selection test substitutes an idle worker. It isolates the cost of selecting a video from detection, encoding, decoding and transport. The separate `npm run test:framing` uses the actual worker and model.

The counts below agreed in Edge 159.0.4402.78 and Chrome 159.0.8154.113 on Windows. Each cell shows **0.17.0 → updated**. Participant count includes the local camera.

| Operation | 2 | 4 | 6 | 8 |
| --- | ---: | ---: | ---: | ---: |
| Elements moved when pinning the first tile | 2 → 1 | 4 → 1 | 6 → 1 | 8 → 1 |
| Full redraw callbacks after one resize event per camera with metrics enabled | 2 → 0 | 4 → 0 | 6 → 0 | 8 → 0 |
| Computed video style reads over 12 speaker changes | 12 → 0 | 36 → 0 | 60 → 0 | 84 → 0 |
| Video width reads over the same changes | 12 → 0 | 36 → 0 | 60 → 0 | 84 → 0 |
| Number formatting calls with unchanged metrics | 8 → 0 | 16 → 0 | 24 → 0 | 32 → 0 |
| Number formatting calls with one changed bitrate | 8 → 4 | 16 → 4 | 24 → 4 | 32 → 4 |
| Tile mutations for one bitrate and one speaker change while hidden | 3 → 0 | 3 → 0 | 3 → 0 | 3 → 0 |
| File panel mutations during one progress update | 7 → 2 | 19 → 2 | 31 → 2 | 43 → 2 |

The hidden test simulates the page visibility signal. The file scenario models the same offer to every other person. One transfer is active and the rest are complete. Only the active progress bar and its percentage change. The fixture checks keyboard focus on pin, gallery order, attached streams, playback state, a changed bitrate and the displayed percentage. The unit tests cover returning to the gallery and refreshing rates, switching the pin, resize notifications, and one automatic download per received file.

## Synchronous work in milliseconds

Each time covers 100 synchronous calls. These are the medians of five batches after warmup in a comparison under light load. The fixture ran the updated version in Edge and Chrome, then 0.17.0 in Chrome and Edge. It ran the counters separately from the timed measurements.

| Eight participants | Edge | Chrome |
| --- | ---: | ---: |
| Unchanged metrics | 4.5 → 0.4 | 4.1 → 0.8 |
| One changed bitrate | 4.7 → 1.2 | 3.7 → 2.3 |
| Tile refresh with unchanged metrics | 7.7 → 4.1 | 6.9 → 5.1 |
| One active file transfer | 16.6 → 2.0 | 16.1 → 1.8 |

Small timing differences varied in both directions. For example, 100 updates to one bitrate in a two-person meeting took 1.1 → 1.7 ms in Chrome and 1.3 → 1.1 ms in Edge. Times were substantially longer under competing load. The operation counts are the repeatable result. These script timings cannot establish a change in whole-call CPU, frame rate or battery life.

## Repeating the check

From the meeting folder, use the same Playwright installation and browser as the call tests. Set `PLAYWRIGHT_PATH` and `CHROME_PATH` when needed. To measure an earlier build, point `MEETING_ROOT` at a copy of its meeting folder and omit `--verify`. With that variable unset, run the current checks.

```powershell
node benchmarks/gallery-work.mjs --verify
node --test tests/call-view.test.mjs tests/framing.test.mjs tests/media.test.mjs
npm run test:framing
```
