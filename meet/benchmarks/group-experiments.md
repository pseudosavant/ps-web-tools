# Group call experiments after 0.18.0

[Method and reproduction instructions](group-method.md)

All counts below are for temporary Edge 159 or Chrome 159 contexts on one Ryzen 5 5500U Windows laptop. The local fixtures exercised synthetic cameras and microphones with real peer connections. Each client ran the whole app. They competed for the same hardware.

## Camera startup and pinning

A desktop gallery can have large square tiles even in a narrow window. The old rule treated these like the short strip of thumbnails below a pinned video. With four desktop participants that often meant a 136p stream. A wider window could instead request 720p for a tile only about 320 CSS pixels tall.

I tried different per-viewer requests with the same processed 480p camera and three viewers at 1280 × 800. The table gives the last viewer's first frame after enabling the camera. Each cell represents one fresh call. Hardware counts come from outbound RTP statistics. The test leaves the hardware preference enabled.

| Requested height | Edge | Chrome | Hardware reports per browser |
| --- | ---: | ---: | ---: |
| 270 | 2.39 s | 1.77 s | 0 of 3 |
| 324 | 2.35 s | 1.78 s | 0 of 3 |
| 360 | 2.08 s | 1.94 s | 0 of 3 |
| 432 | 2.30 s | 2.08 s | 0 of 3 |
| 480 | 14.63 s | 2.65 s | 3 of 3 |

There is no universal hardware cutoff. With a full-size source and the same 432p request, the browser sometimes used three hardware encoders. In four additional Edge trials that took 14.5 to 14.8 seconds for all three viewers. Switching the output canvas from small to large could cause the same penalty during a pin. The 432p result with a small input alone would have overstated the benefit.

I compared two ways to reduce processing for a group. One constrained frame rate alone. The other also reduced the processed image to 480p, scaled the individual copies before growing the canvas, and delayed changing the scales after shrinking it. Here are medians for a 567 × 319 tile. Each row covers four fresh Edge calls, two with blur and two with the default color adjustments. Pin time starts with a remote pin and ends when that viewer reaches 900p, or 720p with blur.

| Processing strategy | Target | Last gallery arrival | Pin time | Gallery fps | Hardware encoders before pin |
| --- | ---: | ---: | ---: | ---: | ---: |
| Limit rate | 324p | 2.34 s | 4.51 s | 12.12 | 0 |
| Limit rate | 360p | 14.66 s | 0.17 s | 14.28 | 3 |
| Limit rate | 396p | 14.59 s | 0.19 s | 14.32 | 3 |
| Limit rate and size | 324p | 2.28 s | 4.69 s | 12.56 | 0 |
| Limit rate and size | 360p | 2.00 s | 13.24 s | 11.52 | 0 |
| Limit rate and size | 396p | 2.17 s | 13.29 s | 11.81 | 0 |

These tests explain why the larger gallery request is 324p. The 360p and 396p options either started slowly or moved the delay to the first person who pinned a video. Pinning at 324p still pays for the first HD hardware encoder. Forcing a software preference or leaving the codec to browser defaults for small copies did not eliminate that cost. All camera tests kept the full negotiated codec list.

## Processing costs in a crowded window

In 48 trials I varied the processing limit while keeping the receiver budgets the same. The table shows medians of four calls per row, two per browser, with the order reversed on the second pass. Each call used an 800 × 800 window, all mics active and a 26 second measurement. The six- and eight-person calls spaced arrivals by 2.1 seconds and camera starts by 1.6 seconds. The GPU column shows the Windows 3D engine busy percentage for this browser. Audio concealment is the percentage of samples replaced by the browser. It is a warning about delivery, not a direct measure of audibility.

| People / cameras | Processing limit | Browser CPU cores | GPU 3D | Delivered fps | Audio concealment |
| --- | --- | ---: | ---: | ---: | ---: |
| 4 / 4 | Full size, 15 fps | 3.74 | 61.6% | 11.32 | 0.38% |
| 4 / 4 | 480p, 15 fps | 3.20 | 54.1% | 11.21 | 0.41% |
| 4 / 4 | 360p, 15 fps | 3.17 | 54.4% | 11.25 | 0.31% |
| 6 / 6 | Full size, 15 fps | 4.88 | 70.8% | 4.81 | 0% |
| 6 / 6 | 480p, 15 fps | 5.07 | 68.9% | 4.86 | 0% |
| 6 / 6 | 360p, 15 fps | 4.89 | 69.1% | 5.25 | 0% |
| 6 / 6 | 270p, 12 fps | 4.82 | 68.4% | 6.21 | 0% |
| 6 / 6 | 240p, 10 fps | 4.72 | 67.9% | 8.22 | 0% |
| 8 / 3 | Full size, 15 fps | 7.42 | 68.9% | 4.28 | 33.61% |
| 8 / 3 | 480p, 15 fps | 7.70 | 64.6% | 5.80 | 14.32% |
| 8 / 3 | 270p, 12 fps | 6.88 | 57.0% | 7.02 | 6.75% |
| 8 / 3 | 240p, 10 fps | 7.04 | 52.1% | 7.71 | 2.35% |

The four-person case keeps a 480p processing ceiling because lowering it to 360p did little for resource use. The 240p limit suits a crowded window with only tiny previews. In the eight-person test it still had 7.88% concealment in the worst run. This is a workload that can saturate the laptop. The numbers do not predict the cost of running a single participant on each of eight separate computers.

## Pressure on a single network path

I ran 12 calls with one camera and every microphone active. Each browser tested 0.17.0 and the initial 480p processing prototype with a 270p medium gallery. Each call had three 27-second stages. The last participant was subjected to 9% simulated packet loss, 40 ms latency and throughput limits of 250,000 bytes per second down and 125,000 up during the middle stage. The numbers below average the Edge and Chrome runs. The camera rate is across all viewers. The loss percentage includes every audio and video path, including unaffected ones.

| Participants | Measured packet loss during restriction, prototype | Baseline fps during restriction | Prototype fps during restriction | Prototype fps after recovery |
| --- | ---: | ---: | ---: | ---: |
| 2 | 8.16% | 14.80 | 16.07 | 19.88 |
| 4 | 5.06% | 9.03 | 13.28 | 13.98 |
| 6 | 3.49% | 8.77 | 8.55 | 8.66 |

The two-person calls stepped down from 1080p to 720p and returned to 1080p. The four-person median during impairment was 270p with the prototype and 136p before. Six-person medians stayed at 136p. No call lost a participant. The synthetic capture rate was approximately 20 fps. These results do not establish 30 fps performance.

DevTools returned success but caused no observable loss when attached after the calls were connected. Those first tests are excluded. Registering the network conditions before creating the peer connections produced observable packet loss. The runner now does that.

## Direct setup and backup relays

The lobby uses seven discovery relays. Once participants are admitted the app also has an authenticated direct route for call setup. The current 1.2 second fallback starts a second set of subscriptions when direct setup is slow.

In 32 six- and eight-person audio trials, allowing up to 1.2 extra seconds whenever one direct connection was already working reduced additional socket opens from 384 to 282 across 16 calls per version. All calls connected. The number of signaling events varied widely even between nominally identical runs.

I then discarded direct setup messages at one guest in 16 four- and six-person calls. Both versions recovered every time. The longer wait delayed the last connection by about 1.2 to 1.4 seconds. This makes an unconditional grace period a poor choice for existing groups.

A second experiment allowed 600 ms only if the number of verified direct peers increased during setup. All 32 fresh groups and 16 impaired groups connected. With a broken route the difference in median time to all peer connections was under 160 ms in each browser and group size. Additional socket opens fell from 360 to 324, but more calls needed at least one fallback. In the fresh groups, the Edge six-person median time to all microphones increased from 13.5 to 14.0 seconds. This result was too variable to justify changing discovery. The original fallback timing and the seven lobby relays remain in place.
