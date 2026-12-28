# Room to Meet 0.25.0

## What to try

- Switch between a phone keyboard, chat, People and Files. The composer and controls stay in the visible part of the page. Tab skips past a long message list in one stop. Arrow keys step through the copy controls.
- Tap a camera or microphone control again while access is pending to cancel the request in the app. The browser may still show its permission prompt. The app stops any device that starts after cancellation. If a remembered input is missing, the selector explains which fallback is in use.
- If someone loses their connection, their tile stays through short interruptions. After 90 seconds disconnected, an online tab removes the stale tile on its next retry. This preserves admission and moderation state. A person who returns still has to complete the authenticated handshake.
- For a stalled camera, open **People → Connections → Save diagnostics** during the call. Save a report on each affected device while the incident is fresh. The report tracks up to two minutes of recent events and counts of streams making progress. Compare capture, effects, encoding, transfer, decoding and presentation. A browser can advance all of these counters while showing a black image. Missing measurements are inconclusive.

The report stays local until you choose to share it. It omits names, links, media, messages, device IDs, network addresses and credentials. Leaving clears the in-memory history. A downloaded file remains on your device. See the [security notes](../SECURITY.md).

## How to read the measurements

The initial candidate was `34354c1`. The final application code is `9381444`, which adds a limited discovery retry for partially connected calls. The page, startup, weak link, file transfer and long recording comparisons used the first candidate. Both versions ran the group matrix, outage tests and browser checks.

The browser tests used synthetic inputs, disposable profiles and a single Windows laptop with a Ryzen 5 5500U. Discovery was simulated locally except for the public checks. Endurance calls ran in the background during other measurements. Load varied, particularly when one machine was running an entire group. Small timing differences are noisy. CPU figures count the browser processes for a meeting, including all tabs.

## Long calls

Chrome ran two real-time 6-hour 24-minute meetings with frozen builds. Each kept the organizer tab open for 32 twelve-minute cycles. A guest reloaded on every second cycle. A third participant joined in a phone-sized window and vanished without pressing Leave. Each cycle included chat, a file verified byte for byte, layout changes, camera effects, screen sharing, a recording export, microphone and camera changes and a 2.4 or 6.5 second outage. Both runs finished all 32 cycles. Each had zero live inputs or peer connections at shutdown.

| Measurement | 0.24.1 | Initial 0.25.0 |
| --- | ---: | ---: |
| Participant tiles after first and last cycles | 3 to 34 | 2 to 2 |
| Document elements after first and last cycles | 1,160 to 2,059 | 1,148 to 1,365 |
| Median JS heap after settling | 10 MiB | 10 MiB |
| Median time for the file step | 836 ms | 712 ms |
| Median time to export and clear a recording | 1,041 ms | 947 ms |
| Median guest reload and rejoin | 1,735 ms | 1,679 ms |
| Mean browser CPU cores across samples | 0.93 | 0.97 |

The original run exposed one extra stale participant tile per cycle. The new run kept two tiles at every settled check. The document still includes chat history. There is no overall CPU saving demonstrated here.

**One check failed in the initial 0.25.0 run.** On cycle 23, the late guest connected to another guest, but the direct connection to the recording organizer was incomplete. The wait for the recording notice timed out at 22 seconds, so the test skipped turning on that guest's microphone. The direct links recovered later in that cycle. The remaining steps and shutdown completed. The runner returned a failure for that call.

We reproduced this situation and added the [partial join retry](#one-missing-connection-in-a-three-person-call). The final code then passed a separate 90-minute call with 12 cycles. Six arrivals had 11.5 seconds of selective disruption. On those joins the recording indicator appeared 13.24 to 14.00 seconds after seeing the first remote tile. With ordinary discovery it appeared in 38 to 355 ms. All 12 settled checks had two tiles on both sides. Both tabs released their inputs and connections. The full six-hour comparison predates this last retry change.

To repeat, run `npm run bench:endurance` with `SOAK_SECONDS=23040` and `SOAK_PERIOD=720`. For the final partial discovery run, set `SOAK_SECONDS=5400`, `SOAK_PERIOD=450` and `SOAK_PARTIAL_MS=11500`. The harness uses fake devices and local discovery. Set `MEETING_ROOT` to an older build to compare it. `BASELINE=1` skips the new two-tile requirement for that build.

## Getting to a call

The [page benchmark](page-start.mjs) alternated the previous release, the updated page and the updated page without the three new module hints. It covered English home and German invitation pages. At 75 ms of added delay per request, median time to usable controls fell from 1,044 to 796 ms in Chrome (eight loads per variant) and from 1,002 to 830 ms in Edge (six). Removing the hints gave 1,109 and 906 ms. With no delay the results overlapped. The hints fetch modules already required by the page. A slow startup gives feedback and suggests reloading if the page takes too long.

With a separate fresh guest process, a 500 ms preview and the opposite browser hosting a synthetic 360p camera, the median Join to video times over five trials were as follows.

| Guest | 0.24.1 | 0.25.0 | First WebRTC constructor on 0.25.0 |
| --- | ---: | ---: | ---: |
| Chrome 159 | 7.64 s | 6.94 s | 1.32 s |
| Edge 159 | 11.84 s | 11.65 s | 6.02 s |

Timing varied with other work. The native startup delay remains. We kept discovery and connection setup behind Join. With warm local Chrome profiles the earlier guest with the new host took 1.27 s, and the reverse took 1.26 s. Cutting discovery traffic after the lobby connected gave 1.30 s. Disabling direct call signaling gave 2.69 s. All four cases passed three times.

## Connection recovery

On the final build the [outage check](check-outages.mjs) interrupted packets and relay traffic, restored connectivity and dispatched an online event. The table gives seconds to a playing frame. The same selected tile, pin and expanded view survived in all ten cases.

| Browser | 2 s outage | 5 s | 15 s | 30 s | 60 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chrome 159 | 0.047 | 1.321 | 1.598 | 1.547 | 1.776 |
| Edge 159 | 0.063 | 0.757 | 6.098 | 5.679 | 5.751 |


See the [controlled impairment tests](impairment.md) for the measurements and tradeoffs. With two bandwidth drops, both updated Chrome trials returned to sustained 720p in 15 to 18 seconds. Neither earlier trial recovered within 25 seconds. Edge improved from 10 to 13 fps to 16 to 19 fps on the restricted link. It also gave up some detail and sometimes took longer to recover. In a three-person call the unaffected viewer retained 720p. The initial bandwidth drop still affected audio. The updated trials concealed more samples during the first seconds, before the first change of ceiling.

### One missing connection in a three-person call

A new participant can enter through an existing guest while the direct route to the recorder is missing. The previous disconnect logic required an existing tile. A peer that had never connected could therefore wait for the next ordinary relay announcement.

The [partial join test](partial-join.mjs) blocked delivery between just those two browsers for 11.5 seconds. The third browser stayed reachable. After the block ended, the first 0.25.0 candidate took 52.98, 53.21 and 55.01 seconds to show the live recording notice. Four prototype retries took 2.75 to 3.42 seconds. On the release build three Chrome runs took 2.89 to 3.09 seconds and three Edge runs took 2.78 to 3.49 seconds. Each ended with all six microphone paths and the expected four recording tracks including the mix. Run `npm run test:partial-join` with `RUNS=3`.

The fix uses the existing two-second control check after verified delegated admission. A missing route can trigger at most four extra lobby announcements over roughly 32 seconds. The callbacks stop on connection, expiry, a change of policy or departure. They share the existing rate limiter and send no list of missing participants. Normal authentication and the live recording receipt are still required. A recording cannot include a remote microphone before its notice is acknowledged by the other app.

## Work done while in a call

In the [display benchmark](display-work.mjs) the eight-person roster went from 14 transport list reads per update to two. One thousand passes took 42.83 ms before and 9.58 ms after. Speaker checks took 31.95 and 8.57 ms. Two-person calls keep the cheaper original path. The snapshot lasts only for that display update. Permission and message checks still use current connection state.

With [seven simulated microphones](hidden-work.mjs), the hidden local effects preview ran at 5.2 fps. With an active viewer, processing ran at 29 fps. Both versions suspended hidden UI level checks, updates and reports. All eight recording tracks were produced in both runs. The updated diagnostic history reuses existing measurements.

## Group calls

Two cameras, one microphone per person and 16-second windows at 1280 × 800 with 1.25 display density. Each successful trial included gallery, recording, pinning, fullscreen, synthetic screen sharing, rejoining and ZIP export. See the [group method](group-method.md). Each pair gives 0.24.1 followed by the final 0.25.0 build.

| People | Gallery CPU cores | Gallery camera fps | Share CPU cores | Screen fps |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 2.55 / 2.65 | 13.73 / 13.35 | 2.96 / 3.08 | 19.97 / 19.09 |
| 4 | 4.50 / 4.70 | 8.26 / 11.18 | 4.99 / 4.28 | 12.11 / 12.00 |
| 6 | 3.38 / 3.25 | 9.67 / 9.70 | 5.39 / 5.31 | 9.02 / 8.99 |
| 8 | 5.65 / 5.17 | 7.41 / 7.74 | 8.04 / 8.48 | 5.81 / 8.27 |

The first eight-person 0.24.1 run lost connections during the share. Only 95 of 112 lobby and call endpoints were connected at the sample. The table uses the completed retry. The four-person gallery also shows how much frame delivery can vary. Both the candidate and the final build held all audio paths through each stage. On the final eight-person run the largest UI timer gap was 138 ms during sharing and 465 ms after a reload. The previous successful share had a 1,118 ms gap. The eight-person share still took over eight cores across the browser. It is a demanding load on one laptop.

The [independent decoder](check-archive.py) read every updated ZIP entry, checked CRCs and decoded all 24 tracks including the four mixes. All tracks contained signal. The widest spread in end times within a call was 49 ms after adding start offsets. The largest absolute difference from the manifest duration was 65 ms on the final build. Local preparation verified 24 clips from its eight-person ZIP. A longer sample from the first candidate had 29 clips. The resume check rebuilt five remaining clips. It did not call a provider.

## Devices, privacy and keyboard access

- The [entry checks](check-entry.mjs) cover nine languages, narrow widths, permissions and clearing private text. Reusing a cleared field could restore a previous invitation or provider key through edit history. The app now discards the editor when clearing those fields. This does not erase the system clipboard or saved preferences.
- The [accessibility checks](check-accessibility.mjs) exercise 108 chat layouts and 18 People and Files layouts. Simulated keyboard changes previously covered the composer in 45 cases, covered controls in 18 and left the log at the wrong position in 83. The updated run reported zero for all three. Focus also stays off destructive actions when controls disappear.
- The [device checks](check-devices.mjs) cover pending permission, a late grant, an unavailable device and cleanup. These are simulated transitions. Test real headsets, device removal and phone backgrounding separately.

In two [media cycle](media-cycle.mjs) runs per build and browser, Chrome took 1.26 s before and 1.64 s after to restart a camera. Edge took 1.31 and 0.80 s. A microphone restart took 75 and 151 ms in Chrome, 180 and 85 ms in Edge. These small samples varied with load and show no consistent speedup. Both versions completed seven additional microphone cycles per run, twice in each browser. A second comparison alternated builds in batches of three, with six trials per release and browser. The other two endurance calls stayed active. The table shows medians in milliseconds.

| Browser and release | Mic restart | Camera restart | First frame after device switch | Share startup |
| --- | ---: | ---: | ---: | ---: |
| Chrome 0.24.1 | 89 | 1,142 | 944 | 273 |
| Chrome 0.25.0 | 83 | 856 | 985 | 289 |
| Edge 0.24.1 | 79 | 753 | 768 | 234 |
| Edge 0.25.0 | 81 | 743 | 759 | 234 |

All 24 trials completed. The main benefit is reliable cancellation.

The [repeat test](check-repeat.mjs) reused the same two tabs for 40 calls. At rounds one and 40 the document node counts matched on each side. After 65 seconds and explicit garbage collection, the test found zero peer connections, media tracks or Web Crypto key objects on either side. Earlier tests retained 43 key objects per tab after just eight meetings. The app now releases the peer key caches when the last room closes. This is a reference lifetime check. It does not demonstrate secure memory erasure.

In six calls each in Chrome and Edge we also checked decoded audio levels. A remote track could still report a muted flag while real audio samples were arriving. The test now checks both playback and sample progress.

## File transfers during video

In [simultaneous transfers](check-transfers.mjs), both sides sent a different file and verified every byte. With a simulated 2.5 Mbps download limit at each end and one camera, the median time to both downloads for 2 MiB each was 14.85 seconds with one chunk in flight, 13.36 with two and 12.23 with four. Each case used three trials. At four chunks, audio concealment ranged from 0.37% to 1.19%. On unrestricted loopback the two 8 MiB downloads finished in a median 2.66 seconds with four chunks or 2.39 with one. This small sample did not justify changing the default.

Use `FILE_DUPLEX=1`, `FILE_REPEATS=3`, `FILE_MIB=2` and `FILE_LINK_KBPS=2500` with `npm run test:files`. The harness configures both receive paths before opening the sockets and checks the transfer time against the physical minimum. Changing the network settings after the sockets opened led to invalid results that we discarded.

## Recording recovery

A separate 3½-hour recording used Edge with a Chrome guest, a third guest in a phone viewport and synthetic audio. The guest reloaded 20 times and returned to the live recording notice in 1.89 to 2.64 seconds. All 41 deliberate audio context suspensions were reported as gaps. They totaled 41.979 seconds. Export took 2.81 seconds. Restoring after a reload took 3.66 seconds and reproduced the 206,730,220-byte ZIP exactly.

FFmpeg decoded the mix and three microphone tracks as mono Opus. The manifest reported 3:29:18.843. After applying each start offset, decoded track ends were 86 to 297 ms later. The 211 ms spread is a limitation for precise editing. These are end times, not a measurement of lip sync throughout the call.

A separate [upgrade check](recovery-upgrade.mjs) stored the same audio using the 0.24.1 writer in 16,748 chunks and restarted Chrome. The new reader restored it in 2.96 and 2.43 seconds. Both ZIPs were identical to the source. Normal deletion took 9.43 seconds in 33 writes. In another run we closed the browser during deletion. After another launch, both the take store and chunk store were empty.

To repeat the recording test set `RECORDING_SECONDS=12600`, `RECORDING_REJOINS=20`, `RECORDING_INTERRUPT_INTERVAL=300`, `RECORDING_RECOVERY=1`, `COLD_GUEST=1` and an unused ZIP path in `RECORDING_ARCHIVE`. Set the two browser paths, then run `npm run bench:recording-call`. Use [check-archive.py](check-archive.py) with `--participants 3`.

## Release checks

- 812 automated tests passed in the working tree and in a clean Windows CRLF checkout. Chrome exercised recording, removal, rejoining, file handling, chat, screen zoom and meeting archives. Edge passed recording, calls, automatic framing, background effects and 16 GPU comparisons.
- Chrome, Playwright WebKit and Firefox each upgraded from 0.21.0, 0.22.0, 0.23.0, 0.24.0 and 0.24.1 with the previous tab open and a pending request. All four browser targets passed entry checks in the hosted and portable versions. WebKit on Windows does not establish iPhone behavior.
- Two captures covered 76 screens each at 1440 × 900 and 390 × 844. Both had zero measured clipping or horizontal overflow. The repeat comparisons passed automatically in 150 cases. Review of the two Connections captures showed live readings, notices and test camera changes. An earlier fixture left a loading message in the background of the sample notes dialogs. The corrected fixture shows the ready home page.
- The [portable file](portable.md) is 17,020,969 bytes or 11,778,329 bytes with gzip level 6, an increase of 9,134 compressed bytes. A locked offline rebuild matched byte for byte. Chrome and Edge checked portable and hosted callers together, no extra asset requests, workers, effects and a simulated corrupted model. No personal recordings, real API keys or paid services were used.
