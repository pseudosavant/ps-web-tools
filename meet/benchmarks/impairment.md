# Weak link recovery

## What changed

The normal 1.5 second media poll checks the selected ICE pair for the requested camera. Two successive reports must show all three signs before the app uses a smaller frame.

- The browser says bandwidth is limiting that camera.
- A camera intended for motion is sending fewer than 12 frames per second.
- The selected pair estimates less than 600 kbps of outgoing capacity.

The camera ceiling for that viewer becomes 270p at 20 fps. A 1200 kbps upper bound leaves WebRTC room to discover when more bandwidth returns. The browser chooses how much to actually send. Data saver, existing group limits, audio protection and lower manual limits still win. A screen share keeps its separate profile. No extra stats calls or messages are required.

When the estimate falls by more than 15% and stays below 650 kbps, the recovery count restarts. The app can restore the previous ceiling after four good polls if at least the last two show 650 kbps or more. A smaller camera can keep showing a bandwidth warning at 7 to 10 fps even as the estimate climbs above 1 Mbps. At higher capacity the app allows recovery if frames are progressing. CPU warnings, receiver loss and audio problems still count. A smooth camera with a low estimate can also recover after ten good polls. Missing or repeated video reports do not advance recovery.

The separate 10 fps audio protection limit sometimes left a similar warning in place after it ended. A camera moving at 8 fps or more with at least 3 Mbps of estimated capacity can then complete the usual five healthy polls. The exception ends with that recovery.

## Running the test

In `meet`, set `PLAYWRIGHT_PATH` and `CHROME_PATH` as in the [group method](group-method.md). Use a Chromium browser with per-page network emulation. Run each comparison in a fresh process.

```powershell
$env:NET_TEXTURE = '1'
$env:NET_LIMIT = '1800'
$env:NET_CASE = 'mixed'
node benchmarks/join.mjs --impairment
```

The runner uses isolated tabs and local mock discovery. It removes STUN servers and uses synthetic devices. One camera sends to a viewer. Both microphones are active. Optional texture replaces the browser's camera pattern with a seeded, panning 720p canvas at 20 fps. The rate ceiling is optional. `NET_LIMIT` accepts 1000, 1800 or 3000 in kbps. Leave it unset for the automatic maximum.

| Setting | Behavior |
| --- | --- |
| `NET_CASE=mixed` | Exercise relay interruption, delay, jitter, packet loss, clean service, weak bandwidth and recovery. A new listener then joins. |
| `NET_CASE=relays` | Check discovery and the late listener alone. |
| `NET_CASE=loss` | Inject 9% loss for 10 s between a 7 s clear stage and a 25 s recovery. |
| `NET_CASE=weak` | Measure a clean link for 7 s, restrict the viewer's download for 24 s, then restore it for 25 s. |
| `NET_CASE=waves` | Repeat the weak stage for 16 s after just 5 s of recovery before the final 25 s on a clean link. |
| `NET_CONTROL=1` | In weak or waves mode, pin the same camera for the impaired viewer and a third person on a clean link. The third person only listens. |
| `NET_KBPS=450` | Limit the viewer's download in kbps, combined with a 30 ms latency setting. Choose 200 to 1000. |
| `NET_BASELINE=1` | Serve the host's video quality policy from Git revision `861772e` with the rest of the fixture unchanged. |
| `NET_TRACE=1` | Include one-second observations and the latest sender poll. |

Each stage includes displayed video fps from frame callbacks, received video payload in kbps, the largest observed frame gap in ms and height changes sampled once per second. The `changes` rows show time in seconds and sender ceilings in kbps, pixels and fps. Recovery time ends at the second consecutive one-second measurement with at least 720p and 12 displayed fps. A null result means this threshold was not seen in the window.

Audio rows list the viewer first and host second. Each includes playback time, new signal energy, packet loss and the percentage of samples concealed by the receiver. Quiet counts intervals without an increase in energy. Settled measurements exclude the first eight seconds. A playing audio element alone cannot demonstrate good sound. These tests check continuity and loss on synthetic microphone signals. They do not measure speech intelligibility.

## Measurements

All calls below used isolated profiles on a shared Windows laptop with a 720p textured scene and an 1800 kbps sender ceiling. The network changes apply to the viewer's tab. This is a browser emulator with local WebRTC connections. Actual throughput varies, and an abrupt rate cut can build a much longer queue than a real network would allow.

### Two slowdowns close together

The `waves` comparison used a 450 kbps viewer download limit. The restriction included a 30 ms delay setting. Payload, height and fps are values at the receiver. Height changes cover all five stages. Each row is a new call, shown in test order.

| Browser and policy | First drop fps | Second drop fps | Height at first drop end | Height changes | Recovery | Concealed audio during first drop |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome original | 5.04 | 8.55 | 360p | 6 | Not reached | 6.78% |
| Chrome updated | 8.12 | 9.99 | 202p | 2 | 18.03 s | 8.06% |
| Chrome updated | 5.87 | 6.74 | 202p | 2 | 15.02 s | 9.44% |
| Chrome original | 5.79 | 7.31 | 360p | 6 | Not reached | 4.29% |
| Edge updated | 17.03 | 18.59 | 270p | 2 | 25.02 s | 2.32% |
| Edge original | 11.62 | 13.17 | 720p | 7 | 10.03 s | 1.93% |
| Edge original | 10.16 | 10.43 | 720p | 2 | 6.02 s | 1.62% |
| Edge updated | 16.44 | 18.29 | 270p | 2 | 10.03 s | 2.81% |

Both Chrome 159 calls using the original policy ended at 360p. The updated policy saw just two height changes in each call. The browser reduced the actual delivered image to 202p under pressure. It recovered to 720p in both trials. The lowest image detail is a cost of prioritizing motion on weak connections.

On Edge 159 the updated camera delivered 16 to 19 fps through the slowdowns. The original camera delivered 10 to 13 fps and held more detail. Both original trials met the recovery threshold sooner. The first updated run reached 720p at 14 s but had a frame gap of 900 ms during recovery. Sustaining 12 fps took the full window. The repeat reached 720p at 9 s and passed the check at 10 s. These are individual measurements. The laptop's load varied.

Audio concealment rose in the first restriction on both browsers. The initial shock accounted for all of this within the first three seconds. The first sender limit change came at least five seconds in. No call concealed additional samples in the remainder of the first slowdown. One updated Edge call concealed 1.06% of samples during the second slowdown. Other second slowdowns had zero concealment. This policy cannot prevent a sudden bandwidth cut from disrupting audio.

### Independent paths in a three-person call

Two Chrome 159 calls used `NET_CASE=weak` and `NET_CONTROL=1`. Only one viewer's tab had the download limit. The other pinned the same camera on an unrestricted connection. Each number below is a single observation.

| 24 s restriction | Original | Updated |
| --- | ---: | ---: |
| Restricted viewer, displayed fps | 4.50 | 8.54 |
| Restricted viewer, final height | 360p | 270p |
| Restricted viewer, video kbps | 338 | 238 |
| Restricted viewer, concealed audio | 10.72% | 12.04% |
| Clean viewer, displayed fps | 18.16 | 19.12 |
| Clean viewer, minimum height | 720p | 720p |
| Clean viewer, concealed audio | 0% | 0% |
| Time to sustained 720p after restoration | 17.01 s | 17.02 s |

Both calls kept receiving audio from the host on the clean path. All concealment on the restricted viewer occurred in the first eight seconds. Once service returned, the original sender changed its limits three times. The updated sender did so once. Recovery time was essentially unchanged.

### Discovery, delay, jitter and loss

The mixed test first closed all 14 simulated relay connections from the server side. All 14 reopened. Event delivery was unavailable for six seconds. The existing call kept playing with zero concealed samples on both microphones. A fresh third listener discovered the meeting at the end of the run and played the camera and both microphones. No real public relay was contacted.

The updated Chrome call registered a peak round-trip time of 18.52 ms on a clear link. With 100 ms added in the viewer tab the peak reached 211.27 ms. Alternating 160 ms and 5 ms delay six times per second with reordering raised peak microphone jitter from 6 ms to 27 ms.

A 9% packet loss setting produced measured microphone packet losses of 9.18% at the viewer and 9.59% at the host. The receivers concealed 7.07% and 8.61% of samples. At six seconds the sender cut the camera ceiling to 240p, 10 fps and 200 kbps. Once loss stopped, the viewer reached the 720p recovery threshold in 19.01 s. The original comparison ended this 21 s stage at 540p. One pair cannot establish a typical recovery time.

The subsequent 450 kbps restriction cut received camera payload to 264 kbps from 1801 kbps in the first clear stage. The viewer concealed 3.75% of audio samples during the restriction. Neither side concealed any samples during the final clean stage. The recovery check passed after 13.01 s. The original comparison took 16.02 s. Both microphones advanced in every stage.

During calibration, closing sockets from the application side left the late listener unable to join. The final test uses a simulated restart from the relay side and checks both the socket counters and the fresh connection. Voluntary client shutdown is outside this test.

### Packet loss and repeated recovery

The loss-only comparison is useful for checking recovery after the app briefly caps the camera at 10 fps to protect audio. The browser reported actual audio losses of 8.95% and 8.48% on the original call and 8.76% and 10.45% on the updated one. The original call met the 720p recovery check after 19.02 seconds. The updated call took 17.01 seconds and a separate trial took 21.02 seconds. These times overlap. The change gives the camera a way out of a stale bandwidth warning. It does not guarantee a shorter delay.

In earlier trials the browser could hold the 10 fps warning even while it reported 3.48 Mbps of available capacity. A separate prototype using a fixed 360p, 15 fps, 500 kbps ceiling still delivered only 360p at around 10 fps at the end of a 25 second recovery. This is why the adaptive camera ceiling leaves more room for the browser to raise its rate.
