# Room to Meet 0.20.0

## Screen review

The local capture run covered 69 states on 0.20.0 and 68 on 0.19.1 at 1440 × 900 and 390 × 844. Confirming a participant removal is new. Each run used fresh profiles, disposable invitations, simulated discovery and Chrome test devices. The transcript and summary use sample notes and a silent audio fixture. Browser permission prompts, system share sheets, installation UI and real mobile browsers are outside this comparison.

- **Entry and invites.** Lower-priority actions have borders and a surface in both themes. The back button now fills the row. Preview releases capture and returns home without reloading the document. Invite and saved meeting headers remain reachable while scrolling.
- **People.** Waiting guests are first. The participant list comes before admission policy and connection details. Rename is next to the list heading. Mute and Remove are separated. The organizer sees the selected name and the effect on admission before confirming removal. A session or identity change invalidates the pending action.
- **In a call.** The narrow toolbar gives its middle buttons extra space. A 550-pixel cap had also been squeezing a single row at tablet widths. The compact mode and existing icon-only layout for the smallest widths remain available.
- **Recordings.** Delete, key management, estimates, copy and playback actions have visible boundaries. Small actions have a 36 CSS pixel minimum height and increase to 44 for coarse pointers. The focus-only skip control remains available to keyboard users. [W3C target size guidance](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)

### Layout checks

The Chrome 159 comparison counted labels whose rendered height exceeded 1.8 times their font size across nine languages and 12 widths from 320 through 1280. Wrapped labels fell from 141 to 55, including nine to zero in English. Longer translations may still take two lines. We retain the full text. Chrome, Edge 159 and Playwright WebKit 27.2 each passed 108 toolbar checks and kept Join in view on all 81 language and size combinations. The geometry checks are useful regression checks. They do not measure readability or replace assistive technology testing.

### Cost of a single participant change

Windows Edge 159.0.4402.78 on one laptop. Each cell reports the median time in milliseconds for a batch of 100 alternating mute updates, over five batches after warmup. One person was also waiting for admission. This measures synchronous view work only. It excludes painting, encoding and network delays.

| People | 0.19.1 | 0.20.0 first run | Repeat | Child list changes per update |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 4.7 | 4.0 | 4.8 | 5 to 2 |
| 4 | 7.4 | 3.9 | 3.9 | 7 to 2 |
| 6 | 10.8 | 3.7 | 3.8 | 9 to 2 |
| 8 | 13.3 | 4.5 | 5.9 | 11 to 2 |

The main improvement is stable, usable controls. An unrelated mute previously replaced the focused Admit button in all four cases. The new version retained the exact node in all four. Two-person timings are close to measurement noise. These results say little about full-call CPU or battery life.

### Loading and reliability

- The first screen requested 45 scripts compared with 47 in 0.19.1 with service workers blocked. The QR renderer and roughly 52 KB library now load only on expansion. The installed app still caches them in the background. The capture test exercises delayed and unavailable QR code loads, switching invitations during a pending import, and clipboard fallback.
- Navigation starts its clean URL check without waiting for cache storage. An unavailable cache can fall back to online HTML, modules and model data. Tests cover rejected storage opens, failed reads, a held read, a missing shell, offline fallback and version changes. Ordinary reloads from 0.19.0 and 0.19.1 passed with an existing tab open. A held model request also passed the upgrade check.
- The four-client Edge test confirmed removal, retained video after key rotation and the approval requirement for a returning guest. A separate recording check exercised a late join, separate microphones, mixed audio, ZIP recovery, caption exports and both provider adapters with simulated responses.
- Edge startup is still variable. In two local Edge test scenarios the first picture took 11.3 and 13.3 seconds. Those tests used a single machine under load. The UI optimization does not address the earlier [encoder findings](edge-restart.md).

## Repeat the checks

Use a local Playwright installation. Set `PLAYWRIGHT_PATH` and `CHROME_PATH` as in the other browser tests. Run from the tool directory. Set `SCREEN_DIR` to a private output folder outside the deployed tree. Capture results contain disposable test URLs. Use `MEETING_ROOT` to run against the files from a different release. Use `node benchmarks/check-entry.mjs --baseline` and `node benchmarks/gallery-work.mjs` for older releases.

```sh
npm test
npm run test:screens
npm run test:entry
npm run bench:gallery
npm run test:call
node benchmarks/join.mjs --check-removal
npm run test:recording
npm run test:inputs
npm run test:recap
npm run test:update
node benchmarks/portable-size.mjs
```

## What to try next

1. Separate the private organizer backup from the default guest sharing path. Keep Copy guest link prominent and show the private backup warning first only if local saving failed or was turned off. Check whether first-time hosts can share the correct link without help.
2. Make recording recovery easier to find after leaving. Show duration, microphone count and whether a local copy can survive a reload. Test long names and multiple takes at 320 pixels.
3. Add a cross-device diagnostic timeline for the first encoded, received, decoded and presented frame. Compare on two physical devices with the same camera conditions. Keep diagnostics local and omit names and addresses.
4. Validate the [single-file download plan](portable.md) with two browsers, a renamed file and a server that rejects all secondary asset requests.
