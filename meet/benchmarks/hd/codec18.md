# Matched call picture quality

This is a separate, **untimed** test. It compares the processed sender track with the corresponding decoded picture. The test does not compare either one with the original camera file. The local track already includes the camera effect and any conversion into the local video track. The receiver measurement includes the codec, color conversions and playback path.

## Reproduction

Use the local browser and recording setup in [frame freshness](fresh18.md). Keep the marked loop outside the project. Run from `meet/`. This example requests the normal codec order followed by H.264. Check the negotiated `codec`, actual dimensions and `payloadKbps` in each result. Use `vp918` to request VP9.

~~~powershell
$env:SUITE = 'call'
$env:TEST_CAMERA = "$env:LAB/marked.y4m"
$env:FRESH18 = 'marker'
$env:CODEC18 = '1'
$env:CODEC18_STRIDE = '5'
$env:HD_OUTPUT = '1'
$env:PIN_OUTPUT15 = '1'
$env:PREFER_H264 = '0'
$env:CASES = 'v448_small_streamHold~stock~single~~control,v448_small_streamHold~stock~single~~control+avc18'
$env:DURATION_MS = '20000'
$env:RUNS = '2'
node --test benchmarks/hd/codec18.test.mjs
npm run --silent bench:hd
Remove-Item Env:CODEC18
~~~

Use a separate unmarked call with the diagnostics disabled to measure speed and bitrate. The synthetic strip consumes bits. The extra snapshots, pixel reads, second copy of each selected patch and same-context peer setup can change performance and encoder behavior.

## Matching and scope

The [adapter](codec18.mjs) accepts only processed call cases on the marked file. The runner starts a disposable lab context with two different pages, two WebRTC peers and no ICE servers. The [probe](codec18.js) samples the processed track with a one-frame reader and the receiving video via presentation callbacks. A preview element in a hidden page can be throttled to one callback per second. The results call the local sample `preview` for continuity. It never searches for camera elements. It takes one temporary `VideoFrame` per observation so the marker and patches refer to the same presentation. The [existing decoder](fresh18.mjs) checks marker orientation, contrast, Gray bits and parity.

For IDs divisible by the stride, the probe reads six three-row strips at native resolution. The top rows are at 16%, 30.7%, 45.4%, 60.1%, 74.8% and 89.5% of image height. This excludes the top marker band. It covers 34,560 pixels per 1080p sample. Detail outside these strips can behave differently.

A randomly named in-browser `BroadcastChannel` carries temporary samples. Each side keeps at most twelve unmatched samples and one unconfirmed observation. At most four messages await acknowledgement. Only aggregate numbers and frame IDs reach the external runner. Pending arrays are cleared when matched or discarded. The probe releases its snapshots, canvas backing storage, channel and event handlers when the test ends.

- A marker run is held until the next valid ID. Repeats make the held sample ambiguous and discard it. Large gaps or backward motion reset the sequence. Invalid IDs, resets, duplicate runs, wrong sizes and read errors are counted separately.
- A match needs an identical ID. Observations use a common browser time base. The receiver may lead the preview callback by up to 150 ms and lag it by the smaller of 750 ms and one third of the nominal source loop. This makes an adjacent loop unlikely to match. Multiple corrupted marker cells can still decode as a different valid ID.
- Compare `matched`, `unmatched`, `preview` and `receiver` before interpreting scores. Low coverage can bias either codec. The `byId` entries allow comparisons restricted to IDs observed by both codecs. A missing score means there were no pairs.

## Scores

All values in `codec18.all` pool matched pairs. `rgbMae` uses 8-bit RGB levels. `rgbPsnrDb` uses a peak of 255 and the pooled channel MSE. A zero error yields `identical` set to true and a null PSNR.

Horizontal and vertical differences use the code-space luma proxy 0.2126 R + 0.7152 G + 0.0722 B. Neighbor pairs never bridge two strips. `gradientRetentionPct` projects decoded gradients onto preview gradients and divides by preview gradient energy. A perfect match is 100%. A constant brightness shift leaves this measure unchanged. A softer edge tends to lower it. Opposite edges may produce negative values. `gradientRmsPct` compares total gradient magnitudes. Noise can inflate this value. `gradientCorrelation` measures agreement in edge direction and position. A contrast range under eight levels increments the corresponding flat-frame counter.

A possible scene transition changes the mean absolute color of a 6 × 8 grid of preview strip bins by over 30 levels between nearby observations. Fast motion or exposure changes can trigger it too. The first observation and long gaps are unclassified. `cuts` and `stable` report matched subsets. `largeDisagreements` counts pairs exceeding that same threshold across the call. They remain in the main score to avoid excluding poorly coded pictures.
