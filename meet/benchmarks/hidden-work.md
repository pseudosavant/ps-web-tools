# Camera previews and speaker updates in a hidden tab

An unseen preview can use less work while the camera stays available. If the tab is hidden, the camera effects pipeline processes up to five frames per second when nobody has asked for the camera. The rule also covers a room where everyone explicitly turned off incoming video. It keeps the protected output track, resolution and renderer. A new viewer restores the ordinary limit before publication. Unknown viewer preferences also require the ordinary limit.

The speaker highlight sampler, optional tile measurements and pending video playback probes sleep while hidden. The app keeps its connection and congestion checks running. Returning to the tab takes a new speaker sample and restarts display statistics. A late sample from before the visibility change cannot turn on a stale highlight.

## Browser measurements

The [local fixture](hidden-work.mjs) used Edge 159.0.4402.78 and Chrome 159.0.8154.113 on Windows. Both used the WebGPU worker with blur, automatic contrast and white balance. A synthetic 640 × 360 canvas supplied frames every 34 ms. Seven simulated peers had real generated audio streams, mocked connection reports and no initial camera requests. Three microphone receivers needed the audio stats fallback. The fixture enabled tile metrics and exercised the optional per-track fallback too.

I compared the [0.20.0](https://github.com/pseudosavant/ps-web-tools/commit/f8f392aa571129892646c9def341bbad6629b177) media controller and effect scheduler with their replacements. Both ran on the same remaining modules. Each phase allowed 200 ms to settle and then counted work for 3.1 seconds. Chrome ran the update first. Edge ran the baseline first. Each cell shows **0.20.0 → updated**.

| Measurement | Edge | Chrome |
| --- | ---: | ---: |
| Hidden preview, effect submissions | 91 → 15 | 91 → 15 |
| Hidden preview, local displayed fps | 29.7 → 4.8 | 29.5 → 5.1 |
| Hidden with viewer, effect submissions | 91 → 91 | 92 → 92 |
| Hidden with viewer, local displayed fps | 29.2 → 29.3 | 29.3 → 29.3 |
| Foreground again, local displayed fps | 29.3 → 29.3 | 29.7 → 29.3 |
| Hidden with viewer, speaker level checks | 119 → 0 | 119 → 0 |
| Hidden with viewer, fallback audio reports | 51 → 0 | 51 → 0 |
| Hidden with viewer, optional video reports | 14 → 0 | 14 → 0 |
| Hidden with viewer, connection health reports | 14 → 14 | 14 → 14 |

All seven speaker highlights returned. Each browser recorded seven microphones and the mix across both visibility transitions. The updated runs decoded 1,032 interior 100 ms windows in Edge and 1,024 in Chrome. Every window contained signal. This check would miss short gaps within a window.

The fixture overrides the visibility signal and uses a simulated camera subscriber. The frame rates measure local presentation of the actual processed stream. The test does not exercise a physical device, native tab suspension, network transmission, a remote decoder or battery life. An operating system can still suspend a background tab. The 84% drop in preview submissions applies only to the idle interval.

## Repeat

From the meeting folder, use the same `PLAYWRIGHT_PATH` and `CHROME_PATH` as the other browser checks. The baseline option reads the two previous modules from local Git history. No media or credentials leave the browser.

```powershell
node benchmarks/hidden-work.mjs --baseline
node benchmarks/hidden-work.mjs --verify
node --test tests/call-view.test.mjs tests/framing.test.mjs tests/media.test.mjs tests/background-effects.test.mjs
```
