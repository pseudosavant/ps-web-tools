# Joining and returning to a call

The local tests separate joining the lobby, verifying a call peer and playing that peer’s video. A person can enter the call before a remote track starts. The browser results measure up to a video element’s first `playing` event. That event does not establish that every pixel displayed correctly.

For audio, camera restarts, screen sharing and repeated microphone changes, see the [0.17.0 media measurements](media-startup.md).

## Reproduce the checks

Run these from `meet/` with Node and an existing Playwright installation. Set `PLAYWRIGHT_PATH` to the Playwright package if it is outside the module search path. Set `CHROME_PATH` to a local Chromium browser to use that browser. These examples use PowerShell.

```powershell
node --test tests/session.test.mjs tests/active-call.test.mjs tests/call-discovery.test.mjs
npm run bench:admission
$env:RUNS = '1'
$env:MODES = 'open,automatic,organizer'
npm run bench:join
npm run bench:join -- --rejoin
npm run bench:join -- --check-removal
$env:MODES = 'organizer'
$env:MISS_CONTROL = 'guest:lobby-name'
npm run bench:join
Remove-Item Env:MISS_CONTROL
```

The browser runner serves local app files, mocks discovery relays and disables external ICE servers. Each participant has a separate browser context. One synthetic camera is capped at 360p and 15 fps. The guest waits 500 ms on the preview by default. The runner checks that no relay or peer connection opened before Join. It uses the app’s normal invitation, lobby, admission and media paths.

- `--rejoin` reloads the guest’s tab. The organizer locks controlled rooms before the reload. The returning guest must see the video again without a second approval.
- `--check-removal` starts a four-person call with automatic admission. It checks all six connections per person, including the lobby links. After removal, the two remaining guests must receive fresh video and exchange chat. The removed tab reopens the invite and waits for approval without media or chat. The organizer then ends the call.
- `MISS_CONTROL` skips one outgoing application message on the first join. Use `host:hello`, `guest:hello`, `host:present` or `guest:present` for any room. Use `host:admit` in controlled rooms. Use `host:lobby` or `guest:lobby-name` with `MODES=organizer`. This models a message lost during setup. It does not simulate individual UDP packet loss.
- `MEETING_ROOT` selects a local copy of the app. Set `GUEST_ROOT` to another copy for a mixed-version call. Set `COLD_GUEST=1` for a separate guest browser process and `GUEST_PATH` to use another Chromium browser.
- `LOBBY_ONLY=1` cuts off relay delivery as soon as the first connection is established. `RELAY_ONLY=1` disables the direct call signaling route. `RELAY_MS=100` adds a 100 ms delay to each simulated relay response or event. Use fresh shells or clear overrides between scenarios.

## Admission and reconnect checks

The in-memory network in `tests/session-fixture.mjs` runs the actual session logic with synthetic participants. It can withhold or delay selected actions independently of the clock. It excludes browser media, network latency, discovery and ICE. The admission benchmark uses fixed loss rules and four simulated two-second retry intervals. It reports a failing exit code if a scenario does not settle.

I ran the suite three times per version. The first group covers open, automatic and organizer approval rooms. It includes clean starts and a single missed Hello, presence, grant, waiting-room summary or guest name where applicable. Returns include participant approval and a case where both sides lose their initial Hello. Changes include lock, unlock, removal, a new organizer device and declined requests. The handoff test keeps fallback call creation outside the observation window so it can only pass by resuming the same meeting.

| Scenarios settled per run | 0.15.0 | Updated |
| --- | ---: | ---: |
| First join | 10–11 of 19 | 19 of 19 |
| Return | 16 of 27 | 27 of 27 |
| Call or approval change | 1 of 14 | 14 of 14 |

Room identifiers and event ordering vary between runs. These are targeted fault cases. The counts do not predict the chance of a failed call. A separate Edge check reached playback in all 16 fresh joins with a single application message suppressed, covering both Hello and presence directions, initial grants, the waiting-room summary and the guest name.

The updated logic checks early at 800 ms after a burst of joins. The existing two-second check continues. Peers can repeat a missing greeting, approval request or presence. A signed policy change gets up to three targeted retries. Declines and removals get up to two. A blocked group notification can hold the queue for up to two seconds before cleanup continues. Delivery to a disconnected peer remains best effort.

A separate open-room check paired the updated client with 0.15.0. Each version took turns hosting. The host was either alone from the start or the last person left in a call. Each guest arrived either before or after the local grace period. All eight combinations passed eight times each. A solo client joins an older client that cannot indicate whether its call is established. A lone proposal cannot move a group. Another check started two guests early and connected only one to the organizer. Both joined once the first guest could pass on an automatic grant.

## Control traffic

These are medians across the same three runs. People joined one at a time. The approval case included a 30-second simulated wait after the guest’s request reached the organizer. The byte counts cover serialized session actions before transport framing. State callbacks are notifications to the app. They are not full page renders.

| Scenario | Session actions | JSON bytes | Admission messages | State callbacks |
| --- | ---: | ---: | ---: | ---: |
| Two people, 0.15.0 | 9 | 4,183 | 2 | 18 |
| Two people, updated | 8 | 3,298 | 1 | 11 |
| Five people, 0.15.0 | 116 | 69,581 | 20 | 138 |
| Five people, updated | 106 | 58,741 | 10 | 68 |
| Waiting for approval, 0.15.0 | 37 | 6,661 | 0 | 41 |
| Waiting for approval, updated | 7 | 1,441 | 0 | 7 |

With four admitted and four waiting for organizer approval, a 30-second window after 10 seconds of settling went from 660 to 36 actions. The updated version sent 6,264 JSON bytes in that window, down from 114,840. Only waiting guests without a signed status from each other kept checking. These are lobby actions, excluding discovery, live media and WebRTC housekeeping.

## Matched local startup

All 144 joins reached verified video. To isolate the session changes, both copies used the 0.15.0 app. One copy used the updated `session.js`. For each browser I ran the builds in three pairs, reversing the order in the middle pair. Each launch used 12 new meetings. Open, automatic and organizer approval each ran four times. I rotated which mode went first and separated that first join from later joins. The test clicked Admit as soon as the request appeared.

The table shows elapsed milliseconds from the guest clicking Join. Each warm row covers 33 calls. Each fresh-process row covers three calls and includes the browser’s first native WebRTC setup. The first three timing columns are medians. The last column is the nearest-rank 90th percentile for warm playback.

| Browser and process | Session | Lobby verified | Call verified | Video playing | Video p90 |
| --- | --- | ---: | ---: | ---: | ---: |
| Edge, warm | 0.15.0 | 400 | 665 | 5,036 | 5,150 |
| Edge, warm | Updated | 395 | 668 | 5,018 | 5,185 |
| Chrome, warm | 0.15.0 | 328 | 646 | 1,040 | 1,147 |
| Chrome, warm | Updated | 314 | 566 | 932 | 1,108 |
| Edge, fresh | 0.15.0 | 9,495 | 9,984 | 14,337 | |
| Edge, fresh | Updated | 9,372 | 9,934 | 14,311 | |
| Chrome, fresh | 0.15.0 | 305 | 554 | 943 | |
| Chrome, fresh | Updated | 306 | 594 | 918 | |

Edge’s warm playback median changed by 18 ms. Chrome’s improved by 108 ms. The ranges overlap. The clear wins are fewer control messages and recovery when the first message goes missing. These results do not establish a general startup speedup.

## Full 0.16.0 checks

All 90 guest reloads returned to verified video. The organizer locked 60 controlled rooms before reload. Those guests rejoined without a new approval. The other 30 calls used open rooms. The harness also checked that the guest’s avatar and waiting message cleared once the video started.

| Host and guest | Reloads | Median call verification | Median video playback |
| --- | ---: | ---: | ---: |
| Edge, both 0.16.0 | 12 | 667 ms | 5,029 ms |
| Chrome, both 0.16.0 | 12 | 583 ms | 947 ms |
| Edge, 0.15.0 and 0.16.0 | 30 | 582 ms | 4,974 ms |
| Chrome, 0.15.0 and 0.16.0 | 30 | 630 ms | 997 ms |
| Edge host, Chrome guest | 3 | 575 ms | 5,762 ms |
| Chrome host, Edge guest | 3 | 657 ms | 1,043 ms |

Times start at the returning guest’s Join click. In the mixed-version checks each version hosted half the calls. Those checks used no added preview delay. The two-browser tests used the same laptop with separate processes. The gap between receiving a track and unmute followed the sender. It was 4,250–4,988 ms with Edge sending and 242–286 ms with Chrome sending on the initial joins.

All 18 joins with a simulated discovery problem reached video. Each browser used all three room modes with relays cut off after lobby connection, direct call signaling disabled, or 100 ms of added relay delay. With direct signaling disabled, the runner saw 13 distinct mock relay hosts, up from the seven used for the lobby alone.

Four separate calls tested removal with four participants each. The removed tab lost its connections and returned to the waiting room on reopening the invite. That tab had no media receivers or chat from the two retained guests during their exchange. Both retained guests played the replacement video after 9.11 seconds on Edge and 1.18 seconds on Chrome. Repeating the test with one retained guest on 0.15.0 took 9.15 and 1.15 seconds respectively.

## Why the first frame can be slow

I traced a local call in headless Edge 159.0.4402.78 on Windows. The sender used the AMD hardware encoder through Media Foundation. I recorded the guest’s first video track event, first unmute and first playback. Additional local probes sampled the sender’s WebRTC statistics. The sender reported no video bytes for most of the delay after the track appeared. Receiver playback began within tens of milliseconds of unmute.

At a 720p and 30 fps cap, these were the observed intervals from track to unmute. The hardware tests include two starts with the default profile. Other variants have a single observation each. This is a device-specific diagnosis.

| Sender variant | Track to unmute |
| --- | ---: |
| Default H.264 Baseline | 4,334 and 4,360 ms |
| H.264 Main | 4,391 ms |
| H.264 High | 4,358 ms |
| Default H.264 with image adjustments off | 4,375 ms |
| Software VP8 | 67 ms |

Chrome 159.0.8154.113 on the same laptop reported the same AMD Media Foundation encoder. Across the same three H.264 profiles it took 247–266 ms to unmute. Removing the app’s Edge-specific orientation handling in a local experiment left Edge at 4,327–4,370 ms. Applying that handling in Chrome gave 271–349 ms. This points to a browser-specific startup cost on this machine. The probes do not identify the underlying driver or browser cause.

Delaying hardware selection by 500 or 1,200 ms got the first software frames on screen faster. Playback then froze for 4,332 and 4,281 ms respectively while the encoder changed. Encoding a blank 360p frame locally with WebCodecs first took 4,340 ms. The subsequent WebRTC sender still took 4,314 ms to unmute. Hardware preference stays on by default.

Native startup also mattered. In a fresh browser process the first WebRTC constructor could block for six seconds. Switching the existing preview check to H.264 or adding a Media Capabilities query did not resolve it. A separate fresh guest process took 11.6 seconds to verify the lobby and 16.3 seconds to start playback in one test. The benchmark allows up to 30 seconds for playback and logs actual elapsed time. These local measurements do not predict public relay, phone or cross-network timing.

## Updating with a tab open

The [update test](check-update.mjs) uses old releases from Git, a local HTTP server with an hour of freshness and two tabs. It checks the app version, a script dependency and the stylesheet on an ordinary reload. A rapid second deployment exercises the next upgrade. The original tab must keep running. The other tab checks a warm reload and an offline reload.

An initial run passed. Repeating the test exposed a delay on Edge 159. The new tab could be running the new page while the previous service worker still controlled it. The installed worker had all its files and had called `skipWaiting()`. One separate rapid double update also got a previous version of the invite module alongside the new script and styles. The test adds a version marker to that module to detect reuse. This was a simulated deployment. We could not establish the precise browser cause.

The [Chromium registration implementation](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/content/browser/service_worker/service_worker_registration.cc) waits for outstanding work or a five-minute limit in this situation. The measured delay fits this behavior. In traces the explicit update request itself finished before the new worker asked to take over. We timed the remaining interval from the version check in the new page to an active registration and a clean release cache. These are background times, separate from opening a meeting.

The lab paired 0.14.0 or 0.15.0 with this release and then a simulated newer version. The immediate and detached variants used an extra local event trace. A separate run without the explicit update request succeeded but took about 2.93 seconds to activate in the first 40 transitions. An older worker already installed in a browser would still make that request.

| Worker strategy | Transitions | Median activation | Longest activation | Over 20 seconds |
| --- | ---: | ---: | ---: | ---: |
| Immediate handoff | 100 | 1.23 s | 299.84 s | 1 |
| Immediate, detached update request | 100 | 1.23 s | 299.93 s | 2 |
| Wait 1,200 ms after caching | 48 | 2.41 s | 2.44 s | 0 |
| Wait 250 ms after caching | 72 | 1.45 s | 1.60 s | 0 |

The shorter delay passed the initial comparison. A follow-up across more starting versions caught another activation taking over 20 seconds on each of Edge and Chrome. Both were during the simulated next upgrade. The release gives page requests 1.2 seconds after the new files finish caching. This applies only when replacing an installed worker. It relies on normal browser update checks and the page’s registration instead of requesting another update inside the navigation handler.

The old worker already requests fresh modules for a changed version. A short delay cannot guarantee that a slow transfer has finished. The test keeps the original tab on its running release and checks each new page independently. The small number of delayed activations makes their true frequency uncertain.

The release passed four rounds from each of nine previous versions on Edge and four on Chrome. Six extra sequences on Edge held a camera model request open in a separate tab. All 156 transitions passed with the 20-second activation deadline. Each pair checked the original open tab, the new version, an invite script marker, a stylesheet marker, a warm reload and offline access.

Firefox also passed from all nine releases. The Windows Playwright WebKit build passed ordinary upgrades from 0.8.0 through 0.15.0. A tab starting on 0.7.0 kept showing that release through five reloads even with the new worker active. An old camera script looked for an element that the current page no longer includes. A new tab loaded the current page, styles and modules. The ordinary WebKit test retains this known failure for 0.7.0. Test the workaround separately with `UPDATE_REOPEN=1` and `UPDATE_FROM=0.7.0`. This does not establish behavior on an iPhone.

Use `UPDATE_BROWSER=firefox` or `UPDATE_BROWSER=webkit` for the extra engines. Use `UPDATE_FROM=0.14.0,0.15.0` and `UPDATE_ROUNDS=3` to repeat selected versions. Use `UPDATE_PENDING=1` to hold a synthetic camera model request open in the original tab while reloading the second one. Run `npm run test:update` without those variables to cover all the supported upgrade paths.
