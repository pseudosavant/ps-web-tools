# Room to Meet 0.9.0 camera tests

## What can you see?

Use **Settings → Camera → Reduce camera grain** for a grainy HD feed. It starts off. Auto contrast and Auto white balance still start on. If the camera or the browser already removes most of the grain, the image can stay nearly identical. Compression can hide the difference at the receiving end.

The earlier filter used a single threshold for brightness and color. A local calculation at the old sample positions predicted no activation in 300 frames of the reference recording. It predicted full activation in all 300 with strong noise added. A browser check on an I420 test chart confirmed the blind spot at lower levels. At noise level 2, version 0.8.0 returned the same values as the untreated feed. This is a plausible explanation for a subtle effect. We did not sample the user's webcam.

## Method

We used Microsoft Edge 159.0.4402.78 on a Windows laptop with a Ryzen 5 5500U and integrated Radeon graphics. All camera inputs were generated or prerecorded. Chromium's test capture device provided a repeatable live 1920 × 1080 stream at 30 fps. No microphone, physical camera, public room, public discovery relay or second device was involved.

* The chart has flat areas, colored blocks, moving steps and fine stripes. Its 4:2:0 planes have independent noise. The level is the approximate standard deviation in 8-bit codes. Other runs isolate brightness or color noise, or add low frequency color patches.
* The recorded tests use a reference clip and excerpts from the [Microsoft Video Conferencing Dataset](https://github.com/microsoft/VCD). The reference itself can include sensor and compression artifacts. For a known target, we compare each noisy frame to its original with identical color adjustment and no added noise. We cannot measure the original camera's true noise against an unknown clean scene.
* The sensor simulation increases brightness noise in darker pixels and adds both fine and coarse color noise. The dim test first reduces contrast to 59% and applies a 1.65× correction to the output. The matched test uses the actual 1080p noisy recording from the call benchmark. Its measured noise standard deviation over the first 12 frames was about 5.8 codes in both brightness and color.
* Quality tests read back the center 896 × 360 of the full output. The static score is the root mean square RGB error, in codes from 0 to 255. We use pixels where the reference brightness changed by at most 3 and the right and lower neighbors differ by less than 4. Flicker measures the frame-to-frame change in the brightness error there. Lower is better for both.
* Motion error uses brightness changes greater than 8 codes. Strong-edge retention compares the filtered and reference gradients. The lag estimate projects the residual on the difference between the previous and current reference. Spatial smoothing can also affect this number. A positive value alone does not establish a visible trail. We separately check changes greater than 28 codes, reversals, fine lines and abrupt scene cuts.
* GPU timestamps cover the applicable render passes. Batch measurements include submission, presentation to a bitmap and a final wait. They exclude the encoder and the receiver. Calls use separate counters with no readback of camera pixels. A cadence above 30 in a short interval reflects window boundaries. The configured maximum remains 30 fps.
* Browser CPU is the total process CPU seconds divided by wall seconds for both endpoints. The Windows package energy counter also includes other work on this computer. Memory figures describe explicit surfaces or calculated traffic before caches, compression and driver padding. These tests do not measure physical bus traffic or battery life.

## Why we tried a single-frame alternative

The first candidate used a second render target on desktop WebGPU. The RGB channels held the stabilized color and alpha held neighborhood brightness. A sharp change at the center or in its surroundings rejected history. Two 8-bit surfaces for alternating frames cost 15.82 MiB at 1080p. A single storage buffer halved this space but made the shader slower. The background modes always used current-frame color only.

The first call series alternated the order of 0.8.0 and this candidate in four pairs per input. Each call included four playback windows of 6.5 seconds, with the tile at 1920, 480, 480 and 1920 pixels wide. The color controls and grain reduction were enabled. All 16 calls stayed at 1080p. These are run medians except for the drop counts, which are totals. Each run's delay is the median of the four window medians.

| Input and filter | Sent fps | Displayed fps | Element drops | Capture to display | Encoder | CPU cores |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ordinary, 0.8.0 | 30.00 | 29.82 | 30 / 3,125 | 98 ms | 28.0 ms | 1.73 |
| Ordinary, first candidate | 29.98 | 29.66 | 127 / 3,122 | 115 ms | 29.0 ms | 1.82 |
| Noisy, 0.8.0 | 29.99 | 29.94 | 16 / 3,127 | 111 ms | 33.7 ms | 1.89 |
| Noisy, first candidate | 29.69 | 29.64 | 35 / 3,111 | 166 ms | 38.8 ms | 2.01 |

One ordinary call, paired-10, accounts for 105 of the 127 element drops. Edge decoded 782 frames and reported no RTP frame drops in those windows. The worker took 2.2 ms at the 95th percentile. Sender gaps were below 50 ms. Despite that, only about 26 fps were visible. There is no evidence that all missing frames were lost in the grain shader. Scheduling and presentation on a machine running both endpoints matter. This result also explains why sender fps alone is an inadequate test.

All calls used hardware H.264. The package counter was near 9.8 W. The same baseline took different amounts of time in later trials. Compare adjacent variants within a series. Avoid ranking separate series by their absolute latency.
