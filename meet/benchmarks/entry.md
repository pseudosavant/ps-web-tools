# Joining on small screens and recovering from permission errors

The guest preview now says you can join with the mic and camera off. Short portrait windows use a tighter layout. In landscape, the video sits beside the audio check, name and Join button.

## Visibility

I measured the bottom of the Join button with no scrolling, using a guest link with the default meeting title. Each row covers all nine languages in Chrome 159 on Windows. The last column gives the most scrolling required to see the entire button in 0.17.0. The updated layout required none.

| CSS pixels | Visible in 0.17.0 | Visible after | Previous maximum scroll |
| --- | ---: | ---: | ---: |
| 320 × 568 | 0/9 | 9/9 | 139 px |
| 360 × 640 | 3/9 | 9/9 | 88 px |
| 375 × 667 | 8/9 | 9/9 | 21 px |
| 390 × 844 | 9/9 | 9/9 | 0 px |
| 540 × 720 | 8/9 | 9/9 | 4 px |
| 667 × 375 | 0/9 | 9/9 | 285 px |
| 768 × 448 | 0/9 | 9/9 | 270 px |
| 844 × 390 | 0/9 | 9/9 | 187 px |
| 1280 × 800 | 9/9 | 9/9 | 0 px |

Edge 159 and Playwright WebKit 27.2 on Windows also showed Join in all 81 updated layouts each. These are viewport checks. A long meeting title, larger text, a keyboard or device errors may still require scrolling. Real iPhones and screen readers need separate checks.

## Device errors and focus

The test pastes an incomplete invite, checks error handling, then pastes a valid invite. It simulates a denied microphone and a missing camera with an 80 ms delay. In 0.17.0, a transient notice was the only explanation for the microphone failure. The camera failure stayed visible. Both explanations now stay in the preview, linked to their respective controls, in all nine languages. Join remains enabled.

In Chrome, a failed **Show devices** request retained keyboard focus in 0 of 9 languages in both the microphone menu and Audio settings. Both checks now pass in 9 of 9. Device, recording and AI settings dialogs fit at 320 px. The test uses a blank API key to check validation. No device, relay or provider access is needed.

## Repeat

From the meet directory, run `node benchmarks/check-entry.mjs`. Set `PLAYWRIGHT_PATH` to a local Playwright installation and `CHROME_PATH` to a Chromium browser executable if necessary. Set `ENTRY_BROWSER=webkit` for the WebKit check. To compare with 0.17.0, point `MEETING_ROOT` at its extracted meet directory and add `--baseline`. That mode reports the old layout and focus results without requiring the new behavior.
