# Room to Meet

Free private video calls. No ads, subscriptions, or apps to install.

The unlisted [meeting app](https://pseudosavant.github.io/ps-web-tools/meet/) is available directly by URL. You can use it without an account.

## Portable download

Download [meet.html for 0.30.0](https://github.com/pseudosavant/ps-web-tools/releases/download/room-to-meet-v0.30.0/meet.html) and optionally its [SHA-256 checksum](https://github.com/pseudosavant/ps-web-tools/releases/download/room-to-meet-v0.30.0/meet.html.sha256). Serve the HTML file from a dedicated HTTPS origin. It includes all nine languages, effects, models, workers and backgrounds. You can rename it. Calls still use discovery relays and WebRTC. Updates are manual.

To build it yourself, run `uv run --locked meet/build.py` from the repository root. See the [packaging and hosting guide](benchmarks/portable.md).

## Recent measurements

- [0.30.0 results](benchmarks/release-030.md) compare upload schedules and measure timestamp accuracy for speech, paragraphs and SRT subtitles.
- [0.29.0 results](benchmarks/release-029.md) cover Luna Low summaries, multilingual paragraphs and finding pauses in noisy audio.
- [0.28.0 results](benchmarks/release-028.md) cover continuous speaker turns, sentence timing, recording playback and the updated controls.
- [0.27.0 results](benchmarks/release-027.md) cover the recording toolbar, one-step transcripts and summaries, SRT downloads and retry checks.
- [0.26.0 results](benchmarks/release-026.md) cover summary languages, optional transcription hints and regenerating a summary from a meeting ZIP.
- [0.25.0 results](benchmarks/release-025.md) cover long calls, [camera recovery on weak connections](benchmarks/impairment.md), private diagnostics, device changes and phone controls.
- [0.24.1 results](benchmarks/release-0241.md) cover [late arrivals and group screen shares](benchmarks/group-0241.md), post-call actions, update checks and a two-hour recording test.
- [0.24.0 results](benchmarks/release-024.md) cover [meeting ZIPs](benchmarks/meeting-archive.md), resumable transcription, corrections and storage warnings.
- [0.23.0 results](benchmarks/release-023.md) cover screen-share zoom, [file transfers](benchmarks/file-transfers.md), chat, motion tests and [two to eight participants](benchmarks/group-022.md).
- [0.22.0 results](benchmarks/release-022.md) cover [data saver](benchmarks/data-saver.md), reconnecting, speaker selection and portable size checks.
- [0.21.0 results](benchmarks/release-021.md) cover portable calls, Edge startup, [hidden camera previews](benchmarks/hidden-work.md), invite layouts, recording recovery and [visual regression checks](benchmarks/compare-screens.md).
- The [0.20.0 screen review](benchmarks/release-020.md) covers phone and desktop layouts, participant controls and startup reliability.
- The [group call and recording report through 0.19.1](benchmarks/release-019.md) compares startup, frame gaps, CPU, GPU and call reliability on one Windows laptop. The [per-call data](benchmarks/groups-019.csv) includes unsuccessful trials.
- [Edge encoder quality](benchmarks/edge-quality.md) explains the tradeoff between a sharper picture and interruptions during H.264 recovery.
- [Camera restarts on Windows Edge](benchmarks/edge-restart.md) covers the hardware encoder delay, camera release and fresh frame checks.
- [Gallery work](benchmarks/gallery-work.md) counts tile moves, label updates and framing measurements with two to eight people.
- [Joining and permissions](benchmarks/entry.md) checks small windows and keyboard focus across nine languages.
- [Transcription and recording](benchmarks/transcript-upload.md) compares local upload preparation, pause placement and interruption handling.

## Getting started

New meetings use an organizer's private start link and a reusable guest invite. By default, guests join automatically once the organizer starts the call. We recommend fewer than 10 people. There is no participant cap. Music mode and background effects start off. Blur and replacement require WebGL 2 or WebGPU. You can still use the camera without effects on other devices.

Open **Privacy & help** on the home page or in Settings for information on invitations, browser support and connection problems. **Diagnostics and saved data** lets you save a local connection report or clear this tool's saved data. See the [beta security review](SECURITY.md) for the scope and limits of these protections.

Room to Meet starts in the first supported language from the browser’s preferences. Settings opens on **Camera**, followed by **Audio**, **Display** and **More**. Open **More** to choose a language. Settings is in the page header before a call and in the toolbar during one. **Browser default** follows the browser again. English, Spanish, Brazilian Portuguese, French, German, Arabic, Hindi, Simplified Chinese, and Japanese are available. A language pack is cached when you use it.

## Run locally

From this directory, run `npm start`, then open `http://127.0.0.1:4173/meet/`. The command uses Python's static server. Chrome, Edge, Firefox, and Safari can open the published HTTPS app directly. Use a published HTTPS URL to test a phone or another machine. A loopback address only works on the machine serving it.

Run `npm test` for the invite, admission, media, chat, and transfer tests. The application itself loads as static HTML, CSS, and JavaScript. The connection code uses a local copy of [Trystero 0.27.0](https://github.com/dmotz/trystero/releases/tag/0.27.0) with [third-party notices](vendor/LICENSE.txt). Invite QR codes use the bundled QR Code Generator. [QR Code Generator license](vendor/qrcode-generator.LICENSE.txt)

Open **People → Connections → Startup timing** to see how long it took to find a discovery relay, connect to and verify the first peer in each room, enter the call, and play remote media. Each value is elapsed time since choosing to join. The time from **connection attempted** to **WebRTC connection created** measures browser setup. The interval from creation to **ICE connected** also includes negotiating with the other browser. The tab keeps these values in memory and clears them when you leave.

For a slow camera, check both browsers. On the sender, compare **Outgoing camera enabled** with **First encode observed**. A long wait here can include codec setup. On the viewer, **Displayed frame received** and **Camera frame sent to display** describe a single frame when the browser reports both times. Compare intervals on the same device. Two people can join at different times. Missing rows indicate an unavailable measurement or a step that has yet to complete.

Run `npm run test:health` to check the contents and lifetime of a local diagnostics download. Use `npm run test:partial-join` to interrupt discovery between a new guest and a recording organizer while another guest remains reachable. The [0.25.0 test notes](benchmarks/release-025.md) include the longer endurance and recovery checks.

Run `npm run test:call` with the same Playwright setup as the join benchmark. It verifies local saves, calendar export, editing and removal before any relay connects. Two isolated browser contexts then use synthetic devices, a simulated share menu, screen lock and local discovery relays. The test checks guest-only sharing, both media directions, reactions, hand signals, renaming, connection notices, screen sharing, hidden self view, unread chat, file transfers and leaving.

Run `npm run test:recording` with the same setup for a longer call with a third participant. It checks recording notices, continuous capture, fullscreen controls, muted intervals, mono playback, ZIP contents, cancellation, reopening a recording, saving after leaving and deletion. It also exercises provider selection, transcription, subtitles, summaries and error recovery. The test simulates media devices, discovery relays and both provider APIs.

Run `npm run test:framing` to check local face detection, manual full frame and cleanup in wide and narrow layouts using simulated video. The test can also use the off-center sample described in the [framing study](benchmarks/hd/framing21.md) if `FRAMING_CLIP` is set.

Run `node benchmarks/check-accessibility.mjs` with Playwright and Chromium to check keyboard navigation, focus after live updates, reduced motion and touch layouts in all nine languages. It uses a simulated call and software keyboard. It needs no media devices or network connection.

Run `npm run test:background` with the same browser setup and a working GPU. It opens a guest preview with a generated video feed. It checks automatic renderer selection, live blur changes, rotation, image replacement, unavailable GPU support and camera release. A simulated model outage checks that the camera stays private. The mobile run emulates a Pixel 7 on the host GPU.

### Before releasing an update

1. Set the same new version in `package.json`, `app.js`, the version meta tag in `index.html` and `sw.js`. The version also names the release cache. Keep the manifest, service worker and links relative to the tool folder.
2. Run the tests and the join benchmark. Check the [removal and rejoin scenario](SECURITY.md#regression-checks). Run `npm run test:update` with Edge or Chrome. It simulates two releases on a private server with another tab open. Check a fresh install and an update during a call.
3. Check the hosted HTTPS build from a laptop and from Safari on iPhone or iPad. Try the guest QR code, a saved private start link, permissions, camera recovery, a file transfer, background effects and reconnecting after a lock or app switch.
4. Repeat on separate connections using home Wi-Fi and a phone hotspot. Check audio and video in both directions. Public discovery and direct connections need a real network test. The offline cache only makes the interface and previously used resources available.

### How updates work

Opening or reloading the meeting page checks the version in a fresh copy of `index.html`. The check uses a fixed path without invitation data. When the version matches, the service worker reuses the installed scripts and styles. It also caches the optional camera models as needed.

When the version changes, the page requests current assets while the worker installs the full release. Open tabs keep running without a forced reload. Reload after the call to pick up the new version. A replacement worker allows 1.2 seconds after caching the new files for page requests to finish. The page can show the update before the worker takes control. See the [update tests](benchmarks/call-reliability.md#updating-with-a-tab-open). If you still see 0.7.0 after an ordinary reload, open the meeting URL in a new tab after the update installs. An old WebKit tab can keep the original scripts.

### Measure join speed

See the [0.16.0 join and rejoin tests](benchmarks/call-reliability.md) for lost approval messages, older guests, locked calls and the delay before the first camera frame. Run `npm run bench:admission` to exercise the session protocol with dropped messages and simulated time.

Run `npm run bench:join` with Playwright and Chromium available. Set `PLAYWRIGHT_PATH` to an existing Playwright installation and `CHROME_PATH` to a Chrome executable if needed. The benchmark opens two isolated browser contexts, serves local files through Playwright and simulates discovery relays. It disables external STUN for these tests. It uses real WebRTC, the app's normal encryption, and a synthetic 360p camera at 15 fps.

The default is five trials per room type. Each trial opens a fresh room, waits 500 ms on the guest preview and then measures Join through first remote video playback. The output includes the host's time from Meet now to seeing the call, the guest's startup milestones, and median times in milliseconds. It reports timeouts separately. The lobby key calculation can start during preview, so its duration can overlap or precede the measured join.

| Environment variable | Effect |
| --- | --- |
| `RUNS` | Number of fresh calls per mode |
| `MODES` | Comma-separated list of `open`, `automatic` or `organizer`. Organizer approval includes the automated approval click. |
| `PREVIEW_MS` | Time on the preview before Join |
| `COLD_GUEST=1` | Launch a fresh guest browser per trial. Use `GUEST_PATH` to test Edge or another Chromium executable. Compare short and long previews to see how much browser setup overlaps with preview. |
| `RELAY_MS` | Delay added to each simulated relay delivery. Direct WebRTC stays local. |
| `LOBBY_ONLY=1` | Drop relay traffic once the lobby connects |
| `RELAY_ONLY=1` | Disable direct call signaling to test public discovery fallback |
| `MEETING_ROOT`, `GUEST_ROOT` | Optional paths to a different build of the tool for both clients or just the guest |

In a local Chrome 158 comparison, we alternated builds for six open rooms and six organizer-controlled rooms with automatic admission per build. The original build reached playback in nine trials and timed out in three. The updated build reached playback in all 12. Among completed trials, median Join to remote video fell from 2,195 ms to 1,455 ms. The separate call connection took 382 ms from discovery to verification, down from 905 ms. These measurements used simulated relays with no added delay. Real networks and devices will vary.

#### First join on Windows

We compared beta 1 and beta 2 on one Windows PC using real public discovery and STUN. Each call used a Chrome organizer and a separate Edge or Chrome guest with automatic admission. The site files were served locally. Both builds used the same startup observer. We measured from the guest's Join click to the first playback of the organizer's synthetic camera and checked that frames kept arriving.

| Guest browser and pause after entering a name | Calls per build | Beta 1 median | Beta 2 median |
| --- | ---: | ---: | ---: |
| Fresh process, 0.5 seconds | 3 | 3,272 ms | 2,071 ms |
| Fresh process, 3 seconds | 3 | 2,323 ms | 1,328 ms |
| Repeat in an existing process | 3 | 1,113 ms | 1,164 ms |

All nine calls per build connected. Across the six fresh launches, median browser setup fell from 1,571 ms to 172 ms. The following interval to lobby ICE connectivity was 207 ms and 231 ms respectively. Most of the improvement came from allowing local encoder discovery to run during preview. Both new lobby relays carried messages in both directions in all nine trials. The two replaced relays did so in zero of nine. This small sample measures startup on this PC and network. It cannot establish long-term relay uptime or connectivity across different networks.

### Measure video and background processing

See the [0.16.0 camera study](benchmarks/hd/STUDY34.md) for how the camera recovers after overload and why the experimental shaders stayed out of the release. See the [0.15.0 sustained camera study](benchmarks/hd/STUDY33.md) for 720p and 1080p playback, renderer and mask measurements on the AMD laptop.

Both benchmarks use the same Playwright and Chrome options as the join benchmark. They run locally without opening a physical camera or contacting discovery relays. Set `BASELINE_ROOT` to an earlier copy of the Room to Meet folder for alternating comparisons. `RUNS` and `DURATION_MS` control the number of rounds and the length of each measurement.

- `npm run bench:video` sends a moving 720p canvas through Room to Meet's publisher and one WebRTC connection per viewer. It measures outgoing video payload, summed encoder time and average encoded fps. All receivers must keep playing. Defaults are six viewers, three rounds and five seconds of sampling after warmup. Try `VIEWERS=2`, `PROFILE=thumbnail`, or `SOURCE=screen` with `PROFILE=pinned`.
- `npm run bench:effects` exercises blur and replacement in portrait and landscape using Chrome's Pixel 7 emulation. Set `CAMERA_CLIP` to a local video file to replace the moving test shape. Use `DESKTOP=1` for desktop and `COMPOSITE=auto,webgl,webgpu` to rotate between automatic selection and each explicit GPU renderer. The results include mask sizes, change times and gaps between frames at playback. The reported processing time sums elapsed time from each captured frame to its matching composite. It includes worker and scheduling delays.
- Use `MODE=blur` or `MODE=replace` with `LANDSCAPE=1` or `PORTRAIT=1` to isolate one case. Set `BASELINE_ROOT` to an older copy of the tool to alternate builds. Run `PROBE=1` separately to measure the time from capture to local playback. Reading the frame numbers adds work. GPU commands can still be running when the compositor submits a frame.
- `npm run bench:quality` compares GPU output with a reference composite using a labeled foreground mask. Set `FIXTURES_ROOT` to a local folder containing a `manifest.json` array of objects with `image` and `alpha` filenames. Use grayscale alpha images with white for the foreground. Use `BACKEND=webgl` or `BACKEND=webgpu`. The report gives mean absolute errors for the whole image and within 12 pixels of the person’s outline. No sample images are bundled or uploaded.

#### Local benchmark results

Two isolated Edge 159 sessions sent moving 1080p test patterns to each other on one Windows PC. The receiving tiles measured 1617 × 908 pixels. Both directions used VP8 over native WebRTC with simulated discovery. The first beta delivered 853 × 480 at 23.8 fps and about 0.78 Mbps per sender. Beta 2 delivered 1920 × 1080 at 29.9 fps and about 3.49 Mbps per sender. Both receivers also switched to 960 × 540 at 15 fps on request and returned to 1080p on Auto. These rates describe the synthetic scene. A physical camera pointed at a still subject may use much less bandwidth.

In two Chrome 158 trials with three desktop viewers, the 720p canvas benchmark delivered 1280 × 720 to every receiver. The medians were 24 fps per viewer and 3.58 Mbps total upload. The higher quality costs more upload and encoding time. This test sampled 6.5 seconds after warmup.

#### Earlier group and effects benchmarks

Chrome 158 sent a 720p test scene to local WebRTC receivers. The table shows medians from alternating five-second samples. The six-viewer normal camera test ran three rounds per build. The other tests ran two. Upload is the sum of video payloads sent by one publisher. Encoder time sums WebRTC's reported encoding time across senders, which can work in parallel.

| Viewers and requested video | Upload before → after | Encoder ms per second | Average fps per viewer |
| --- | --- | --- | --- |
| 2 viewers, normal camera | 1.47 → 1.59 Mbps | 136 → 129 | 24 → 23.9 |
| 6 viewers, normal camera | 4.78 → 1.66 Mbps | 518 → 252 | 24 → 14 |
| 6 viewers, camera thumbnail | 1.38 → 0.51 Mbps | 200 → 81 | 12 → 7.4 |
| 6 viewers, pinned screen share | 13.99 → 6.04 Mbps | 1,924 → 662 | 30 → 12 |

This earlier comparison used the first beta's 800 kbps cap for two viewers. The six pinned screen receivers kept the source's 1280 × 720 resolution. Actual rates depend on the scene, browser, device and connection.

A historical mobile comparison used a local 30 fps webcam clip and the former CPU worker. Each build ran twice per orientation and effect, with four seconds of sampling per trial. Mean processing time per second fell from 376 to 204 ms for blur and from 364 to 204 ms for replacement. Mean delivered video fell from 19.4 to 13.3 fps for blur and from 21.5 to 13.7 fps for replacement. These are elapsed times in mobile emulation. Physical phone performance and battery use require device testing.

### GPU effects in beta 4

Edge 159 on integrated AMD Radeon graphics played a [30 fps webcam sample](https://commons.wikimedia.org/wiki/File:Raw_Video.webm) through a 720p canvas. The results average three alternating four-second blur trials and two alternating 3.5-second replacement trials per build. The first beta 3 blur run fell back to the older main-thread GPU implementation. The others ran in a worker.

| Local playback | Beta 3 | Beta 4 |
| --- | ---: | ---: |
| Medium blur | 23.9 fps | 27.4 fps |
| Replacement | 15.7 fps | 26.4 fps |

In two separate runs per build, the median time from frame capture to local blur playback stayed near 33 ms. The 95th percentile fell from 55–64 ms to 33–34 ms. These times exclude WebRTC encoding, network and remote playback.

Quality tests used the first 12 labeled [P3M-500-NP](https://github.com/JizhiziLi/P3M) validation images, including four portraits. Mean absolute opacity error near the outline fell from 12.31% to 8.96% for GPU blur. Compared with the reference composites, RGB error around edges fell 28–30% across all three blur levels and 11% for replacement. These stills cannot measure flicker or fast movement. A 512 × 288 mask improved edges slightly further but delivered fewer frames. A 640 × 384 mask failed badly on some images.

### Background effects in beta 5

The blur pass now excludes the foreground before filtering on browsers with Canvas filter support. Longpipe also uses the previous mask and low-resolution colors in GPU memory to reduce flicker. Only the current frame supplies colors to the call. Smoothing can reduce the current opacity at uncertain edges by up to eight percentage points. A pause of 125 ms or longer clears the influence of earlier frames. The app keeps the original mask if the extra shader cannot start.

Tests used Edge 159 on integrated AMD Radeon graphics. The same local 720p webcam playback test averaged 26.6 fps in beta 4 and 26.7 fps in beta 5 across three alternating five-second trials per build. Results varied across runs. These tests do not establish a speed increase or measure battery use.

| Experiment | Result |
| --- | --- |
| Background-aware blur | With 12 labeled subjects on three known backgrounds, mean color spill in the outer 24-pixel band fell 89% on Low and 94% on Medium and High. Each comparison used the same mask and a clean background processed by the same filter. |
| Temporal stabilization | Across 384 frames generated from labeled stills, stationary edge jitter dropped from 1.674% to 1.395% of the opacity range. The benefit was small in slow pans and negligible in fast pans. All 12 hard cuts matched the original mask. |
| Adaptive resolution | On the 12 labeled photos, mean edge opacity error measured 9.92%, 8.96% and 8.62% at 384, 448 and 512 pixels on the long edge. With four inference passes per frame to simulate overload, switching down averaged 17.5 fps versus 17.1 fps at a fixed 448. |

These synthetic scenes isolate specific kinds of error. They do not cover all lighting, hair movement or occlusion. Desktop Longpipe checks GPU completion every fourth frame. A size increase requires 12 consecutive samples below 13 ms. The app waits longer before recovering from a slow period. Switching sizes can still cause a brief delay.

### Longpipe GPU preview

Open the [background preview](benchmarks/effects.html) on HTTPS or localhost. Start the camera once and switch between Auto, WebGL 2 and WebGPU. Auto uses the renderer preference for the selected effect. The page disables any renderer that fails the capability check. The two fixed choices require a working GPU backend in a worker. WebGL 2 needs floating-point render targets. The preview stays local, leaves the microphone off and never joins a meeting. It does not change meeting preferences.

Both Longpipe GPU renderers keep the Longpipe Small mask, its recent history and the background in the same GPU context. They use the full-size camera colors to refine the outline. Blur excludes the foreground and runs at one quarter of the width and height. Only the finished picture comes back to the page. The browser still moves full frames into and out of the worker. Choosing WebGL 2 or WebGPU directly fixes the model input at 448 × 256 on desktop or 384 × 224 on mobile and swaps these dimensions in portrait.

This earlier comparison includes the retired Canvas baseline. The table shows median local playback rates from three rounds per effect on Windows with Edge 159 and integrated AMD Radeon graphics. Each round sampled the same 720p, 30 fps clip for 10 seconds per renderer. Renderer order rotated. All three used the same 448 × 256 mask size and frame pacing. The last column measures mean absolute opacity error within 12 pixels of the subject outline across 12 labeled P3M-500-NP photos. Lower error is better.

| Renderer | Low blur | Replacement | Outline error |
| --- | ---: | ---: | ---: |
| Earlier Longpipe with Canvas | 24.3 fps | 24.2 fps | 8.96% |
| WebGL 2 | 27.1 fps | 24.3 fps | 8.55% |
| WebGPU | 24.6 fps | 22.2 fps | 8.56% |

Results varied between rounds. WebGPU replacement ranged from 16.3 to 29.0 fps. Median time to start Low blur was 0.41 seconds for WebGL 2 and 1.06 seconds for WebGPU. On WebGL 2 a larger 512 × 288 mask reduced outline error to 8.31%. This small still-image sample cannot predict how hair looks in motion. These tests do not measure network latency, power use or physical phone performance.

- To compare both GPU renderers, set `CAMERA_CLIP`, `DESKTOP=1`, `LANDSCAPE=1`, `COMPOSITE=webgl,webgpu`, `MASK_WIDTH=448`, `RUNS=3` and `DURATION_MS=10000`. Run `npm run bench:effects`. Use `COMPOSITE=auto` and omit `MASK_WIDTH` to test the meeting defaults with adaptive resolution.
- `npm run bench:composite` is an alias for `npm run bench:quality`. Set `MASK_WIDTH` to 384, 448 or 512. Set `OUTPUT_DIR` to a private directory outside the site to save a visual comparison.

## Invites and sessions

Choose **Meet now** for a new call with your mic and camera off. The pencil next to your name lets you change it, name the next meeting or choose who can start and join. The first person in the room can copy the guest link directly. **Invite** offers guest sharing during the call. Organizers can open **More options → Organizer links** for their private start link.

**Create a link for later** makes a reusable invite without starting a call. Guests can open the link, scan its QR code or paste it under **Join a meeting**. Use **Private start link → Download my start link** for a private text file if you need to start the meeting on another device. Anyone with this file can act as organizer. If saving is off or fails, the backup controls open automatically.

Anyone with an open-room link can start a call. An organizer-controlled room waits for its private start link. Automatic admission is the default. The organizer can also choose to approve people or let any admitted participant approve them. Returning guests can rejoin an active session from the same browser tab. Room to Meet remembers the last display name you used in this browser. An organizer can remove a guest, lock entry, leave the call running, or end it for everyone. A removal during automatic admission switches the room to organizer approval. This lets the organizer review new requests made with the same invite.

In-call moderation applies to the current call. Presence, chat, access decisions and in-progress transfers clear when the call ends. Downloaded files belong to their recipients. A network partition can delay a signed end message. After leaving, you can rejoin with devices off, copy the guest link, start another meeting or return home.

### Saved meetings and calendars

**Save meetings on this device** is on by default. Turn it off on shared devices. The **Saved meetings** list holds up to 100 rooms created in this browser profile. It excludes meetings you only visited. At capacity, keep your new start link yourself or forget an older room to make space. Turning off saving keeps existing records. **Forget** and **Forget all** remove local records. Previously shared links keep working.

Use **Edit** to change a saved time or duration without changing the link. The name and access rules travel in each invite. Changing them requires **Create new links**, which makes a separate room. Keep or forget the old entry as needed. Send the new guest link to everyone who should use the new room.

Open **Add to calendar** when the invite is ready or from **Saved meetings → Invite**. Choose a date and time in the device's time zone. The schedule is a reminder. It does not limit when the room opens. Download the .ics event for Apple Calendar or another calendar app. Where supported, you can also share the file directly. The buttons for Google Calendar, Outlook.com and Microsoft 365 open a draft with that provider. Save the event there. Later changes in Room to Meet do not update calendar copies.

The share menu, QR code, calendar file and calendar providers get only the guest link. A web calendar also gets the event title and time when you choose it. Only use destinations you trust. If you follow a guest link from your calendar with saving enabled, **Start as organizer** appears when this browser holds the matching saved private link.

### During a call

- The timer next to the meeting status shows how long you have been in this call. It starts after admission and resets when you leave.
- Use **Reactions** or **Shift+R** for a quick response. Raise or lower your hand there or press **Shift+H**. Your hand stays up until you lower it.
- Right-click someone's tile or tap their name to open their controls. With the name focused, press **Shift+F10**. **Mute** turns off their microphone for the whole call. They can turn it back on. You can also mute someone in **People**.
- Choose **Turn off incoming video** to stop receiving just that person's camera for this call. You can still hear them and see their screen shares. Use the same menu to turn the camera feed back on.
- Open **People** to rename yourself. The new name applies to future messages and is remembered for the next call.
- Every call starts in **Gallery**. Select **People → Speaker** to follow the person talking. Pinned tiles take priority. Choose **Settings → Display → Compact toolbar** for smaller controls. Press **?** to see the shortcuts.
- **People → Connections** shows a local estimate for each connection when recent measurements are available. Fair starts at 200 ms round trip or 2% incoming packet loss. Poor starts at 400 ms or 5% loss. Loss includes incoming audio and video and needs at least 20 packets in a sample. The browser's offline and recovery notices describe its network status. A direct call may keep working while offline.
- **Settings → Display → Hide self view** hides your tile when others are present. It leaves your camera and any screen share running. Use the camera button to stop video.
- **Keep screen awake during calls** is on by default where supported. The app releases its screen lock when you switch tabs or leave. Battery saving or browser policy can prevent a lock. Both display choices are saved in this browser.
- While sharing, use **Stop sharing** above the toolbar or press **Shift+S**.

## Connections and privacy

Trystero uses up to seven public Nostr relays for lobby discovery. The room identifier, random 256-bit lobby secret, and organizer credentials are carried in the URL fragment. The static page request omits the fragment. Treat the full link as a credential when you share it. Trystero encrypts setup messages and verifies peer keys against their WebRTC connections. Room to Meet verifies organizer credentials before connecting. [Trystero signaling](https://trystero.dev/docs/signaling-strategies/) · [Trystero peer verification](https://trystero.dev/guides/self-certifying-identity/)

Opening an invite prepares lobby keys locally while you choose your name and devices. On Windows, opening a valid invite or choosing **Meet now** also gives the browser a head start on video encoder setup. Room to Meet waits until you join to contact discovery relays or start WebRTC. **Meet now** creates a fresh room immediately. Saved links allow time to find a call already in progress.

In organizer-controlled rooms, the lobby sends signed waiting status and the proof needed to verify it. A waiting applicant shares their name with verified approvers. The full roster and a fresh call secret go to admitted participants and to organizers who prove they hold the private organizer key. Open rooms admit invite holders automatically. The secret stays in memory and creates a separate discovery topic and WebRTC room for the call. Room to Meet checks current lobby admission and the authenticated call connection before exchanging audio, video, chat, or files.

Admitted peers use the verified lobby connection to exchange encrypted setup messages for the call. The call still establishes and authenticates its own WebRTC connection. If direct setup takes over 1.2 seconds, Trystero also tries the call's separate discovery topic on a second pool of up to seven public relays. A peer running the previous version of Room to Meet without direct setup support triggers that fallback immediately. Reload all tabs for the latest video negotiation fixes.

The bundled Trystero file has local changes. Keep the pending media negotiation fix, local key preparation and eviction helpers, peer cache cleanup, and [topic strategy](https://trystero.dev/docs/signaling-strategies/#custom-signaling-strategies) adapter with deferred socket cleanup when updating it. Rerun the negotiation tests and both discovery failure scenarios after an upgrade.

Public Cloudflare and Google STUN servers help browsers find direct paths. WebRTC can choose a local route when both devices can reach it. People with the invite can learn peer network addresses during direct lobby connections. Discovery relays can observe the IP addresses and timing of their own connections. Open **Connections** in the **People** panel to check discovery, peer connections, and startup timings measured locally for your join. [WebRTC security architecture](https://www.rfc-editor.org/rfc/rfc8827.html#section-6.4)

Each participant uploads a stream to every viewer who requests it. Expect the best experience in small groups. Disable camera or screen reception to stop the corresponding outgoing stream to your browser. Resize the group, lower outgoing quality, or turn cameras off when audio or video quality drops.

## Video and audio

Before joining or in **Settings → Audio**, turn on the microphone to see its level. The meter never plays the mic back. **Test speakers** plays a short local chime without requesting microphone access. During a call, mute your mic and stop sharing system audio first. If your browser supports speaker selection, choose an output in **Audio**. Otherwise use your system sound settings. If a chosen speaker disconnects, select another output or use **Use default speakers** to resume playback.

Use the arrows beside **Mic** and **Camera** in the preview or call to choose an input. The same choices are in **Settings → Audio** and **Settings → Camera**. Choosing a device leaves a muted mic or disabled camera off. If the browser hides the list, **Show devices** briefly opens just that input to reveal the names. The temporary stream stays on your device. A disconnected input stays off until you retry. Device choices last for this page, including a rejoin. To keep them across visits, enable **Remember mic, camera and speakers in this browser** under **Audio**. This saves device IDs in browser storage. Turn it off to forget them. Other apps on the same site can read this storage.

The camera arrow lets you switch directly between **Off**, **Blur** and **Replace**. Choosing an effect leaves a disabled camera off. Open **Background settings** to choose an image or change the blur strength. Effects start off. When you enable **Blur**, the default strength is **Low**. Choose **Very low**, **Low**, **Medium**, **High** or **Very high** without restarting the camera. Room to Meet remembers the strength in this browser. Previously active Medium and High settings keep the same amount of blur under the new names High and Very high.

Expand **Settings → Camera → Video quality** to set separate maximums for your camera and screen share. Both are capped at 30 fps, including in Auto. Resolution, frame rate and bit rate can fall below these limits when your device, connection or the size of a viewer's tile calls for less video.

Switching tabs keeps your call active. Leaving the meeting or navigating away stops your camera, microphone, and screen capture. If the browser temporarily pauses the camera, the preview or your tile shows its status. If the camera stops completely, use the camera control to start it again.

When a camera fails to start temporarily, Room to Meet waits 350 ms and tries once more with a lower resolution. It skips the retry if access was denied, no device was found or you left the meeting. Check the preview or **Settings → Camera** for recovery suggestions.

With one or two desktop viewers, an unpinned camera in Auto can send up to 1080p at 30 fps and 3.5 Mbps per viewer. Pinning raises the ceiling to 4.5 Mbps. You can change outgoing camera limits during the call. Mobile devices and thumbnails use smaller automatic budgets. The camera, effects, browser and available bandwidth all affect what arrives.

Small gallery tiles can request a lower camera resolution. This helps keep video moving as people join. When everyone has a small view, the sender can also process fewer pixels for color adjustments or background effects. Pin a camera or expand it to request more detail. Some Windows versions of Edge take several seconds to start the HD encoder.

Camera limits use the shorter edge so portrait and landscape get the same resolution budget. On supported versions of Edge for Windows, the call asks the sender to rotate the picture before encoding. This avoids relying on the viewer to apply rotation metadata. A stalled mobile camera encoder or a stalled video element can retry once for the affected viewer. If a picture stays black, try turning incoming video off and back on from that person's tile.

With three or more viewers, Room to Meet counts every outgoing camera and screen copy. With three to five copies, a normal desktop camera targets up to 720p at 24 fps and 1.2 Mbps per viewer. Six or more copies use smaller budgets. Pinned tiles get priority. Screen sharing reduces motion first to preserve text detail. Each connection can step down independently under sustained strain and recover after five healthy readings. The app checks every 1.5 seconds even when tile metrics are hidden.

Hold **Space** during a call to temporarily turn on an off microphone. Release it to turn the microphone off again. A soft outline appears around a participant's tile when their microphone audio comes through above the speaking threshold.

Choose **Record** on the call toolbar or press **Shift+A**. If you already have a recording, choose **New recording**. Review the options and select **Start recording**. Organizers can start recordings in controlled meetings. Anyone can start one in an open room. Current participants and late arrivals get a prominent notice. A red **Recording** button stays in the header. Narrow screens show **REC**. In fullscreen the button appears over the call or the selected tile. Select it to see who is recording. Anyone can choose **Stop recording** there. New arrivals never pause it. Each browser automatically reports when it displays the notice. The recording excludes remote microphones without that confirmation. Use the same current release on all devices.

Check permission to record and share audio. The notice does not collect individual agreement. The recorder can choose **Download mix** or **Download ZIP**. The ZIP includes that same mix, one mono file per included participant and a `timing.json` file with start offsets in milliseconds. The recording browser encodes every track in the same format, independently of each connection's WebRTC codec. Only shared microphones are included. Video and screen audio stay out of the recording.

If the device suspends audio, the recorder sees **Recording paused**. Open it and choose **Resume recording** if audio does not restart automatically. If the device cannot resume within 20 seconds in the foreground, the app tries to save the partial take. Gaps are omitted from playback. In `timing.json` each new gap contains the recording position `atMs` and the missing wall time `durationMs`. The recording and transcript use the same playback clock. If a laptop sleeps without sending a pause event, the app also checks for missing time by comparing audio and browser clocks. This can miss short stalls or sleep that stops both clocks.

**Download before closing or reloading the tab.** After leaving, open **Recordings** on the meeting end screen or beside Settings on the home screen. Listen to **Meeting mix** or pick a microphone to check it. Drag the playback slider or use the arrow keys to move by one second. Hold Shift with an arrow key to move by ten seconds. Playback stops when you close the dialog or start another recording. A browser can block a download, so check your downloads before closing the tab. Closing the tab, reloading, clearing saved data or a browser crash can lose the recordings, transcripts and summaries.

If you need protection against an accidental close, check **Keep a recovery copy on this device** before you start. It starts off for each recording. Open **Recordings → Restore audio** in the same browser profile to retrieve the last saved audio. You can cancel a restore and try again. Canceling leaves the local copy intact. A partial copy can lose the last few seconds. Recovery excludes transcripts, summaries and upload progress. A new transcription starts from the beginning and may incur new charges.

Recovery copies include names and voices. Other pages on this origin can read them. They expire 24 hours after the last write. The app removes expired copies when it next checks storage. Browser cleanup can remove them sooner. Deleting a long recording can take several seconds. If the browser closes after deletion starts removing audio, the next storage check finishes the cleanup. Use **Delete** on the recording to remove its copy, or **Privacy & help → Diagnostics and saved data → Clear saved data** to clear inactive copies on this device.

To review a download later, open **Recordings → Open ZIP**. Choose an original Room to Meet archive. The browser verifies the files locally. Reopened microphones use the names in the archive. A mix alone has no separate speaker tracks. Removing the recording from the list leaves the downloaded file intact.

In **Transcript and summary**, **Save meeting ZIP → Download meeting ZIP** saves audio, progress, the SRT transcript and any summary. This ZIP is unencrypted and includes every microphone, even if you skipped some during transcription. [See how to pause, resume and correct the transcript](benchmarks/meeting-archive.md).

### Optional cloud transcription and summary

1. Open **Recordings** on the home screen or **Record** during a call. Choose **AI transcript and summary** on the recording you want. Opening a recording or adding a key sends nothing.
2. Use **Add API key** to select OpenAI or OpenRouter. **AI settings** also lets you do this before a meeting. Check **Use only in this tab** to discard a new key on reload. Otherwise keys are stored in plain text in this browser profile. Other pages on this origin can read them. Use **Remove key** per provider or **Clear saved data** for both. Remove an existing saved key before switching to a temporary one.
3. Check **Microphones** to change which tracks to send. All start selected. A microphone can pick up other voices nearby. **Estimate on device** checks the selection without a key or upload. Simultaneous voices count separately. OpenAI estimates include rounding per request. Check the provider's rates. Summaries and retries can cost extra.
4. Choose **Transcribe and summarize**. The provider receives the selected speech clips, then the full transcript with timestamps and speaker names. The transcript follows the spoken language. The summary follows the Room to Meet language shown above the button. Change it in **Settings → More → Language**. Keep the tab open. You can close the dialog and return through **View progress**.
5. Choose **Download transcript** for an SRT file with speaker labels and timestamps. **Download summary** saves plain text. Select a time in the summary to hear the source. Check the result before sharing it.

Under **More options**, clear **Include summary** to send only the selected audio and optional spelling hints. You can review or correct the transcript before deciding whether to send the text for a summary. Enter unusual names and terms separated by commas. These spellings go with each clip. Quiet stretches are skipped locally. Background noise can still be included. OpenAI sends the first clip alone and then up to three at a time. You can turn off parallel uploads. OpenRouter sends one at a time.

**Review transcript** and **Copy transcript** show timestamped paragraphs. Both providers use GPT-6 Luna with low reasoning for summaries. In the same request, Luna suggests where to start a new paragraph by quoting the opening words. Room to Meet matches those words against the original speech. It keeps speaker changes and pauses separate. Without a summary, the browser can still group sentences locally. The SRT download uses shorter blocks for playback.

The original recording stays intact. The first transcription upload from each microphone covers up to 12 seconds. Later uploads cover up to 60 seconds. Sustained silence ends a clip early. Near either limit, the browser looks for a pause in the last six seconds. A cut can still fall inside a word during continuous speech.

The transcript joins consecutive clips from one speaker. When the provider returns only text, the browser estimates timestamps by matching pauses in the audio to punctuation. These calculations stay on your device. If the pauses are unclear, the browser estimates times from the length of the text.

**Review transcript** opens search, editing and playback. Search covers all pages. Browser Find covers only the visible page. Filter by speaker or use the arrow keys to move between lines. Press Enter on a timestamp to play it. **Show current line** returns to the playing section. For overlapping voices, try **Play only the speaker’s mic at each timestamp**. Two people using one mic share a label. Check names and timing, especially if nearby mics picked up the same speech. Overlapping speakers retain overlapping cues. Search and speaker filters leave the download unchanged.

**Stop processing** preserves completed clips. Resume with the same microphones. The next attempt after a provider error sends one clip at a time. A provider may bill interrupted requests. A new audio-only import starts over. Use **Save meeting ZIP** to keep progress. If the summary fails, download the transcript immediately or retry the summary with text alone. For an existing summary, choose **Regenerate**, check the provider and language, then confirm. Save the original first to keep both.

See [recording tests and transcription research](benchmarks/recording.md) for measurements, models and limitations.

### Camera background and image adjustments

In **Settings → Camera → Camera background**, choose **Blur** or **Image**. Choose a [built-in scene](benchmarks/backgrounds/README.md), the blue gradient or your own JPG, PNG or WebP file. Selecting a scene keeps your last upload available. Click the filename to use it again. Your image and preferences stay in this browser. Room to Meet waits for a processed frame before sharing video. If no renderer works, the camera turns off. Check Settings for the reason and use **Retry camera** when available.

Room to Meet checks your browser and automatically chooses how to process your background. On computers with packed integer dot products, half precision and Float16Array, the app prefers WebGPU. On other devices it prefers WebGL 2 when available. If one path fails, the app can try the other one. It remembers a working fallback separately for blur and replacement. Clearing meeting data resets the fallback. The app stores no timings or graphics identifiers. There is no separate speed test during camera startup.

Very low and Low blur reuse a reduced, already blurred background on the GPU to suppress flicker in still areas. The filter rejects history near people and on large color changes. It clears history on camera changes, pauses and resizing. Medium and stronger levels keep their existing blur. The earlier XL renderer remains available for local benchmarks. See the [0.2.0 measurements](benchmarks/hd/STUDY20.md) for the earlier tests.

In **Settings → Camera → Image adjustments**, Auto contrast and Auto white balance start on. Grain reduction starts off. This browser remembers each choice. Older versions left unchecked options out of saved settings. Missing color choices now default to on. The controls work with any background setting. With the background off they skip the segmentation model entirely.

Color and grain alone allow up to 1080p on desktop or 720p on mobile by default, at up to 30 fps. With **Blur** or **Image**, **Max resolution** controls a separate limit. Choose 720p (the default) or 1080p. Your outgoing camera limits still apply. Without working WebGL 2 or WebGPU, the camera can run without image adjustments. If you select blur or a replacement, the camera stays off until it can apply that background or you turn the background off.

- **Reduce camera grain (720p+)** smooths brightness and color noise separately. It works best on dim, grainy video. With a background effect, it filters the opaque foreground. Fine textures can look softer in low light. Other people may see a smaller change because video compression already removes some grain.
- **Auto contrast** expands a narrow range of light and dark tones. It can make grain more visible. It cannot restore detail already lost in bright or dark areas.
- **Auto white balance** reduces color casts using bright, near-neutral areas of the camera image. If the room has strongly colored lighting, compare with the setting off.

The color controls share a small camera sample twice a second. They adjust the video locally and leave the camera hardware settings and replacement image alone. Changing settings can briefly pause the picture while a new effect starts. The same remote tile stays in fullscreen when the browser supports replacing the track. See the [0.9.0 camera tests](benchmarks/hd/STUDY27.md), [0.8.0 playback study](benchmarks/hd/STUDY26.md), [0.7.0 camera measurements](benchmarks/hd/STUDY25.md) and [0.6.0 comparisons](benchmarks/hd/STUDY24.md).

Version 0.3.0 reuses GPU buffers and packs the camera and opacity data more tightly. Compatible WebGPU devices can import the camera frame directly. The [performance study](benchmarks/hd/STUDY21.md) includes playback and power measurements.

### Framing and video quality

Find **Keep people in frame** under **Display → Video tiles**. On the Camera tab, expand **Video quality** to adjust encoding or outgoing limits. This section starts closed each time you open Settings. Both preferences stay in this browser. **Clear saved data** resets them. The footer shows the installed version outside a call. In a call, look in Settings.

- **Prefer hardware encoding** starts on. Room to Meet asks the browser which negotiated camera format it expects to encode smoothly and efficiently at the current size and frame rate. Turn it off to prefer software. Your browser and driver make the final choice. This leaves screen sharing and the other participant's encoder alone. If the browser cannot make this choice, video can still use its usual format.
- **Keep people in frame** starts off. Turn it on to gently shift the visible part of one cropped remote camera at a time. The middle 46% of the visible tile stays still unless a cheek is near the edge. A lightweight motion check can wake the detector early. A sustained shift takes 0.4 to 1.2 seconds to confirm. The view eases into a pan and slows to a stop over roughly 0.95 to 1.6 seconds. Longer moves and clipping risks trigger a faster response. Ambiguous faces pause framing. It respects reduced motion and leaves self view, full-frame video and screen shares alone. No face locations or crop hints leave your device. It never changes the outgoing picture.

In **People → Connections**, each active camera direction shows its frame size, frame rate, bitrate and average processing time when the browser reports them. The chart covers up to one minute. The target is the browser's current request. A still scene often needs much less. The individual charts stay in memory and are excluded from the diagnostics file.

If a call freezes or breaks up, open **People → Connections → Save diagnostics** while you are still in the call. The local file includes up to two minutes of recent connection events and counts of advancing video streams at each stage. It can help distinguish a stalled camera or encoder from a network or playback problem. Moving counters alone cannot tell whether the picture is black. Reports contain no pictures, audio, names, addresses or links. Leaving clears the recent history.

If a picture stays small, check the sending computer. **Source** is the size going into the encoder after any effects. **Limit** is the current outgoing ceiling for this viewer. **Thumbnail** means the viewer requested a smaller picture. A CPU or bandwidth label shows a limit reported by the browser. On a healthy desktop connection with unexplained low resolution, the app can reapply the limits and refresh that viewer's outgoing track once.

For a persistently overcompressed HD camera on a healthy connection, the app can try one other efficient H.264 profile that both browsers already agreed on. This keeps the current track and never raises your limits. See the [0.5.0 measurements](benchmarks/hd/STUDY23.md) and the [original codec comparison](benchmarks/hd/STUDY22.md).

The mic meter now warns about sustained peaks. When you test your mic before joining, it also flags several seconds of near silence. These checks use the existing local meter. They do not record audio.

Desktop effects default to 720p at up to 30 fps. Phones and touch-first tablets default to 480p at up to 15 fps. Choosing **1080p** raises the output ceiling when the camera has enough detail. It keeps the same frame rate limits. The setting stays in this browser. If frame delivery or encoding struggles, the effect steps back down and waits for sustained recovery before trying HD again. The existing per-viewer video limits still apply.

Supported browsers move camera frames directly into the worker. The video element path remains available elsewhere. Both GPU renderers refine uncertain edges with a small trained network and vary the blur radius near the subject. They accumulate blurred colors in linear light. Portrait video swaps the mask dimensions. Like any background effect, the mask can miss objects or leave part of a room visible.

The app adjusts how finely it separates you from the background. It starts at 448 × 256 on desktop and 384 × 224 on mobile. At 720p on desktop WebGL 2 or packed WebGPU, it can load a 369 KB decoder and reach 640 × 384. At 1080p the desktop limit is 448 × 256 on WebGL 2 and 512 × 288 on WebGPU. Mobile tops out at 512 × 288. These sizes describe the segmentation mask. Your camera can still send a full HD picture.

Earlier manual edge choices return to automatic in 0.9.0. The larger XL model is still available to the benchmark suite. Regular calls do not download it.

Beta 19 adds the WebGPU XL option for blur and replacement. Very Low and Low smooth diagonal edges by averaging in linear light. Very Low uses a finer background grid. The camera defaults are unchanged. The [beta 19 study](benchmarks/hd/STUDY19.md) covers visual checks, receiver playback and motion experiments.

Beta 18 makes background effects faster. WebGPU reuses working memory, processes neighboring pixels together and skips unnecessary blending. WebGL uses more efficient filters for desktop camera sizes. The models, camera defaults and privacy settings are unchanged. The [beta 18 study](benchmarks/hd/STUDY18.md) covers sustained playback, motion quality and experiments with XL.

Beta 17 combines four resize operations with the WebGPU calculations that use them. It reduces working memory without changing the model download or default resolution. The [beta 17 study](benchmarks/hd/STUDY17.md) compares the new kernels, experimental correction networks and motion quality at 1080p.

Beta 16 extends packed 8-bit calculations on supported WebGPU devices. The model download and renderer preferences stay the same. The [beta 16 study](benchmarks/hd/STUDY16.md) measures worker time, moving edges and 1080p playback. The trained encoders and alternating XL experiment remain in the benchmark suite.

Beta 15 speeds up WebGL blur by skipping redundant work where a pixel is entirely foreground or background. The [beta 15 study](benchmarks/hd/MULTI.md) includes 1080p call measurements, multiresolution masks and joint training on webcam and motion clips. The new models remain experimental.

Beta 14 loads model data and rendering code in parallel. It also reuses identical WebGPU pipelines and batches shader compilation. The [beta 14 study](benchmarks/hd/VIDEO.md) covers startup times and experiments with smaller decoders and real motion. The experimental models are separate from the app.

Since beta 13, desktop WebGL 2 uses a [learned motion correction](benchmarks/hd/ACCELERATION.md) on Automatic and XL from 448 pixels up. It uses recent colors and opacity in GPU memory. This correction changes the mask only. A camera change, resize, long pause or scene cut can discard that history. No call footage goes into training.

Desktop WebGPU can use the same correction at 448 and 512 with accelerated 8-bit inference. This requires packed integer dot products, half-precision shaders and Float16Array. When unavailable, WebGPU keeps its floating-point renderer. If the accelerated pipeline fails to initialize or process its first frame, the worker can retry with that renderer before releasing any video.

Run `npm run test:shaders` for the GPU parity checks. The [HD experiments](benchmarks/hd/README.md) describe the training procedure, reference images, quality metrics and local WebRTC checks. The experiments used data from Jizhizi Li, Sihan Ma, Jing Zhang and Dacheng Tao, [Privacy-Preserving Portrait Matting](https://arxiv.org/abs/2104.14222), ACM Multimedia 2021.

The Camera tab checks support inside a worker without accessing your camera or loading model files. Both paths require offscreen rendering, bitmap transfer and the ability to capture processed video. WebGL 2 needs floating-point color attachments. WebGPU needs a working adapter and device. The app loads model files only when you use an effect.

When neither renderer is supported, Blur and Replace are disabled. A saved effect remains selected to keep your background private. Select **Off** explicitly to use the camera without processing. If a renderer fails during a call, Room to Meet stops sharing its video and tries the other renderer once. If neither works, the camera stays off.

Press **?** to see the toolbar shortcuts. **Settings → More** has the shortcut list and **Live caption help**. The help links show how to enable captions for meeting audio on your own device. You can turn shortcuts off for this browser.

Use **Fullscreen** in the toolbar to expand the call. Use the button on a camera or screen share to expand just that video. Where supported on iPhone, this opens the native fullscreen player. Safari may keep its address bar for the whole call or if it declines fullscreen video. To open the whole meeting without the Safari toolbar, add Room to Meet to the Home Screen and launch it from there.

**Pin** keeps a tile prominent alongside the others. New incoming screen shares pin automatically by default. **Settings → Display** has the auto-pin option and **Show video metrics on tiles**. Camera tiles use a centered crop. Use the tile's frame control to show the full picture. A crossed-out microphone on a participant's tile means they aren't sending mic audio.

On someone else's shared screen, use **Zoom in** to enlarge details up to 5× just for you. Drag to pan and select the percentage to fit the whole picture again. You can also double-click a detail or pinch on a pinned or fullscreen share. With a zoom control focused, use the arrow keys to pan, **+** and **-** to zoom, and **0** to fit. Zoom resets when the share stops. On an iPhone, zoom in before expanding the tile to keep these controls in the browser. The system video player has its own controls.

Where screen capture is available, share a separate tab for tab audio. Room to Meet sends system audio when the browser can apply its own-audio exclusion to the capture. Wear headphones when speakers would feed sound back through the microphone. [W3C Screen Capture](https://www.w3.org/TR/screen-capture/#dom-mediatrackconstraintset-restrictownaudio)

Music mode starts with camera and screen sharing off and exposes the microphone's speech-processing controls. Measure one-way sound delay by recording a test click at the sending microphone and the receiving wired headphone output on the same recorder. Keep the devices close enough to record both signals and try both a local network and two distinct internet connections such as home Wi-Fi and a hotspot. Record the browser and headset used with the result. The round-trip network time in **Connections** is a separate diagnostic.

## Chat and files

From Chat, People or Files, use the left and right arrows on the tabs to switch panels. Escape closes the panel and returns focus to the button that opened it. In the chat history, Tab reaches one copy button. Use the up and down arrows there to move through messages. Home and End jump to the first and last messages.

Use **Search chat** to find a person or phrase without hiding the surrounding messages. Enter moves to an older match. Shift+Enter moves to a newer one. Escape clears the search. The copy button by a message copies the original text, including Markdown. The download button beside the empty search field saves the last 200 messages still in this tab with UTC times. The file is plain text. Keep it private.

Open **Formatting help** in Chat for examples of bold, italic, underline, inline code, quotes, fenced code blocks, and lists. Web addresses and HTML appear as text. Press Shift+Enter for a new line with a keyboard.

Scroll up to read earlier messages. **Jump to unread messages** takes you to the first unread message still in the log. **Jump to latest** returns you to the bottom. The log holds up to 200 messages in memory.

Under **Files**, choose an audience. Select one or more files with **Offer files**, or drop them on the dashed area. The default is everyone currently connected. If the selected audience changes while the picker is open, choose the files again. Each recipient can have four pending offers from you. Further offers wait in a queue for that recipient. A badge on **Files** shows incoming offers.

Accept a file to download it automatically when the transfer finishes. Use **Download** in the transfer list to save another copy. The sender and recipient can cancel transfers. A normal browser download supports up to 50 MiB per file. Larger transfers use a browser save picker to write the file incrementally. Transfers negotiate up to four chunks in flight per recipient and pause further sends when call audio degrades.
