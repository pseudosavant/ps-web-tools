# Group call tests for 0.24.1

All participants ran in separate browser contexts on a single Ryzen 5 5500U Windows laptop. These are load tests. They use real WebRTC with synthetic media and loopback discovery. A separate three-person endurance recording was running at the same time. The main calls ran in Chrome 159 at 1280 × 800 with 1.25 device density. See [the method](group-method.md).

## A seventh person joins an existing gallery

The first six people joined 1.7 seconds apart with two cameras and six microphones already enabled. Once the senders settled at 240p, a seventh person joined with another microphone. The window after all cameras arrived lasted nine seconds. Each full call has 42 remote audio paths and 12 camera paths.

The initial problem was a jump in the shared processing size. A peer awaiting its first request cannot receive video yet, but it could force the camera back to full-size processing. Some participants also briefly request a normal camera before their gallery settles. With six active camera recipients, normal streams already have a 240p ceiling or lower. The sender now holds the existing thumbnail size for pending requests, and honors the normal ceiling. A local full-size view and individual pins can still ask for more detail.

| Build | Calls completed | Camera previews above 240p during arrival | New viewer first frames |
| --- | ---: | ---: | --- |
| Chrome 0.23.0 | 2/2 | 4 of 4 | 3.46 to 6.83 s |
| Chrome, hold pending requests only | 2/2 | 1 of 4 | 3.26 to 7.05 s |
| Chrome 0.24.1 | 3/3 | 0 of 6 | 4.00 to 5.14 s |
| Edge 0.23.0 | 2/2 | 4 of 4 | 3.91 to 4.83 s |
| Edge 0.24.1 | 3/4 | 0 of 6 in completed calls | 4.03 to 6.92 s |

One Edge run timed out after 180 seconds waiting for the first six people to establish their connections and reach the target preview size. The seventh guest had not tried to join yet. Two fresh repeats passed. The test now logs connections, attempts and preview size when that precondition fails.

The four original Chrome cameras displayed 132 enlarged preview frames at 720p. Edge showed 69 at 720p and 41 at 1080p. These measurements count local preview frames, not GPU submissions or network pixels. We saw less redundant work, with no consistent improvement in time to first video.

In a separate seven-person Chrome call with one camera, a pin brought the source up to 1080p in 412 ms and delivered 540p to the selected viewer in 504 ms. The other five viewers stayed at 120p. Returning to the 240p source took 1.95 s. The same check expanded and restored the local fullscreen view without replacing the stream.

## Screen sharing

One call per group size compared two capture settings twice each. The picker returned a synthetic 1280 × 720 camera. We measured 20-second windows, alternating which setting went first across the groups. Rates are the actual capture rates. The browser tree CPU includes every participant in that group.

| People | Source fps | Share fps per viewer | Received height | Browser CPU cores | Longest timer delay |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 6 | 20 | 9.03, 9.02 | 720 | 5.22, 4.64 | 24 ms |
| 6 | 12 | 9.03, 9.00 | 720 | 5.18, 5.05 | 15 ms |
| 8 | 20 | 8.61, 8.55 | 720 | 8.26, 8.32 | 36 ms |
| 8 | 12 | 8.54, 8.60 | 720 | 8.40, 8.45 | 50 ms |

The lower capture rate did not consistently reduce CPU usage. We kept the existing limit. The synthetic source does not measure the cost of capturing a real window. The app still requests up to 30 fps and adapts each outgoing copy.

## Combined stress

Using the 0.23.0 application, all participants joined with microphones. Four of four, three of six and four of eight shared cameras. We exercised recording, pinning, fullscreen, screen sharing, a guest reload, readmission and a ZIP export. Each stage below used a 24-second window.

| People | Active microphone paths | Remote camera paths | Browser cores in gallery / presenting | Largest timer delay presenting | Tracks in ZIP |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 12 | 12 | 5.74 / 5.42 | 16 ms | 5 |
| 6 | 30 | 15 | 4.76 / 6.14 | 19 ms | 7 |
| 8 | 56 | 28 | 7.18 / 9.20 | 550 ms | 9 |

The first eight-person attempt ran alongside additional browser tests and failed during the guest reload. The returning guest had one connected transport and no audio. The repeat completed all stages but needed 95.7 seconds for all cameras and showed 29 timer delays above 100 ms across the eight pages while sharing. An additional eight-person experiment stopped before sharing because the original benchmark counted 63 audio reports for 56 expected microphone paths. That sample had changed connections, so we discarded its rates. The revised check counts fresh energy by receiver and reports inactive streams separately. All 56 paths advanced in the later four-share run.

These results do not establish a safe maximum room size. Running every participant on one laptop can saturate it. Use separate devices to assess a real room. The app has no participant cap.

## Final build repeat

On 0.24.1, six participants joined two seconds apart before turning on all six microphones and three cameras, with blur selected by the organizer. The benchmark measured one 30-second gallery window and four 30-second windows each while pinned, sharing a screen and after a guest reload. All 13 windows held 60 connected transports, 30 microphones with fresh energy and 15 remote camera paths. The largest timer delay inside those windows was 17 ms. Initial setup was busier, with a 556 ms timer delay.

All five other participants received the synthetic share within 611 ms. Its median received height was 960 pixels and it played at about nine frames per second. The recorder exported a mix and six separate microphones in 690 ms. This repeat enabled cameras after the group connected. It does not test simultaneous camera startup with the join button.
