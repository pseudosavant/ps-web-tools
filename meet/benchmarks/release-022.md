# Room to Meet 0.22.0

## Interrupted calls

The [outage test](check-outages.mjs) uses two isolated profiles, synthetic cameras and microphones, real WebRTC and local relay simulation. It drops all WebRTC packets on one side, blocks both sides of discovery, confirms that displayed frames stop, restores the network and signals online. The timer ends on a new displayed frame with connected transports and an active audio stream. This exercises the app's recovery path. It cannot simulate every OS sleep policy or a new public IP.

| Interruption | Chrome 0.21.0 | Chrome 0.22.0 | Edge 0.22.0 |
| --- | ---: | ---: | ---: |
| 2 s | 0.25 s | 0.09 s | 0.09 s |
| 5 s | 1.31 s | 0.27 s | 1.45 s |
| 15 s | 5.32 s | 2.16 s | 6.53 s |
| 30 s | 48.92 s | 1.82 s | 6.61 s |
| 60 s | 19.15 s | 1.88 s | 6.74 s |

These are single sequences on Windows under varying load. Chrome and Edge versions were both 159. In 0.21.0 the three longer outages lost fullscreen, the pin and the tile. Both initial candidate runs kept all three, with one remote audio element and two people in the roster. A spurious offline and online pair did not replace the working connections. A separate 15-second Edge interruption with a synthetic resume event took 5.82 seconds to recover. Silent network changes can take longer.

Trystero's early retries can all happen offline. The app repeats existing lobby discovery on return if an admitted participant is disconnected. It also gives silent drops four extra chances in the first minute. It leaves healthy connections alone. No new endpoint, credentials, identity storage or access to media is involved. The view matches the admitted identity, drops stale media and temporarily reserves the tile. Native fullscreen controlled by an OS can still end independently.

In a second test there was no online or resume signal. With two scheduled discovery retries Edge took 8.83, 14.50 and 25.03 seconds after interruptions of 15, 30 and 60 seconds. Spacing four retries through the first minute changed those times to 9.15, 7.05 and 9.27 seconds. All three calls kept the same tile. Use `RECOVERY_EVENT=silent` with `OUTAGES=15,30,60` to repeat this sequence.

## Bandwidth and devices

[Data saver measurements](data-saver.md) include encode counters, actual frame rate, switched comparisons in two four-person calls and limits of the test. The normal quality defaults are unchanged.

The [device check](check-devices.mjs) covered simulated output selection, denial, unplug, opt-in storage, clearing and reload at 320 and 1280 pixels. It checked data saver persistence and no unrequested capture or discovery. Real audio routing still depends on the device and browser. The entry suite covered nine languages, 117 dialog layouts and 108 toolbars.

## Portable build

The HTML is 16,924,182 bytes and 11,748,668 bytes with gzip level 6. The [build guide](portable.md) covers size reporting and verification. The browser test covered a portable host, portable guest and hosted guest on different origins, mock transcription, recording, background effects and modified model rejection. There were zero extra portable app requests. Worker model loading skips a synthetic Response and still checks integrity. The offline rebuild matched exactly.
