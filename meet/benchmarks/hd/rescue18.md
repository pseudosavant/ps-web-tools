# A second opinion when XL loses the person

This [private WebGPU experiment](rescue18.mjs) asks whether the 640 × 384 HD model can recover a small subject that XL misses. HD can also pick up the wrong object. The experiment limits its influence to frames in which XL has almost no foreground. It uses the shipped Small encoder and HD decoder. There are no new weights and no settings in the application.

## Two schedules

| Flag | When HD can run |
| --- | --- |
| `rescueFresh18` | On each frame with very low XL occupancy |
| `rescueFourth18` | On the first frame and every fourth frame thereafter, if XL occupancy is very low |
| `rescueShape18` | Fresh schedule with a spatial concentration requirement |
| `rescueMotion18` | Fresh schedule with a foreground motion requirement |

XL runs on every camera image. Each [gate](rescue18-shaders.mjs) samples 4,096 locations on a regular 64 × 64 grid. It considers XL nearly empty if fewer than 64 samples are above 0.75 opacity and fewer than 128 are above 0.25. Those are about 1.56% and 3.13% of the image. The decision uses no position prior. It does not check clip identifiers or labels.

When a check is due and XL is nearly empty, the packed HD graph ingests the same camera texture. Its own census must find at least eight samples above 0.75, at most 1,024 above 0.25, and at least half its support above 0.75. These are initial guardrails against weak, diffuse or very large additions. They do not prove that the candidate is a person.

Accepted HD opacity is upsampled onto the XL grid using four bilinear neighbors weighted by RGB agreement. It can increase raw opacity only. The model retains XL's original color channels. The existing history filter, full-camera upsampler, coverage exclusion, blur and composition still run after the merge. A rejected check leaves the raw XL result untouched. A prior merge can still influence the history filter.

On intermediate frames the slower schedule can reuse the last successful hint if XL is still nearly empty. Recovered XL occupancy or a failed nine-point scene check discards the hint until the next scheduled check. A per-neighbor color test fades reused opacity over an RGB root-mean-square difference of 0.06 to 0.15. There is no motion compensation. A moving hand may therefore disappear or leave a trail. The renderer never composites old camera color.

A change of camera size, history reset or non-increasing timestamp restarts the schedule. The next image is also eligible after 125 ms since the last scheduled check. Short clips, slow inputs and gaps can produce more checks per frame than the long-run cadence at 30 fps. Replays use source timestamps. Burst and call tests use the normal worker clock.

## Independent confidence checks

The original fresh trial recovered some distant subjects but also accepted a large spurious region. The following two checks examine different evidence on the same 4,096 samples. Both retain the original minimum confidence and occupancy requirements. Neither uses the label, the clip identity or the subject's position.

**Spatial concentration** measures the covariance of sample coordinates with HD opacity above 0.25. Each sample contributes a unit square, including 1/12 of within-cell variance per axis. For a uniform ellipse, the area is `4π√det(covariance)`. A proposal must occupy at least half that area. This ratio allows a tilted or elongated silhouette and does not depend on its scale. Several distant fragments can fail the test. A solid false positive can pass it.

**Relative motion** compares the fresh XL input color to the preceding frame's camera color at each probe. A change above 0.08 in any RGB channel counts as movement. The proposed foreground must contain at least two moving samples. Its movement rate must reach 1.5 times the rate outside the proposal plus two percentage points. A clock discontinuity, first frame or the standard nine-probe scene cut vetoes the addition. Static people can fail this test and a moving background can still pass. The decision uses previous RGB only to count motion. All new opacity and displayed color come from the current frame.

## Cost and limitations

The [backend](rescue18-backend.mjs) instantiates both models on one device. It snapshots the original operation table before installing the XL overrides. The two graphs share the camera texture and command queue. Both sets of weights, pipelines and intermediate memory remain resident. That adds startup and memory cost even if HD never runs.

A GPU decision changes the X dimension of each indirect dispatch to zero when the HD pass should be skipped. Only scheduled frames submit the HD commands. The gate also controls a separate indirect merge. There is no extra readback or CPU wait. Command validation, the occupancy check and changes of compute pass can still affect frame time when XL is confident. Measure those costs on a real browser.

The checks can let a solid background object through if XL sees no person. Compare excess sharp background as well as missing foreground. The cache can also lag when a subject enters just after a check. Evaluate this tradeoff on empty rooms, off-center people, distant entrants and fast high-contrast motion before considering public use. This experiment assumes the person is almost entirely missing. It cannot recover a second person when XL already recognizes a prominent first person.

## Comparison

Use the [packed XL setup](xl18.md#video-worker-and-call-runs) with fixed weights, internal size and output dimensions. Run each policy separately in the video suite. Compare the same labeled clips in every trial. These flags use the original camera input path and exclude the flow, correction and profiling experiments.

~~~powershell
node --test benchmarks/hd/rescue18.test.mjs
$env:SUITE = 'video'
$env:CASES = 'v1280_xl_streamHold~~~~xlWide18'
npm run --silent bench:hd
$env:CASES = 'v1280_xl_streamHold~~~~xlWide18+rescueFresh18'
npm run --silent bench:hd
$env:CASES = 'v1280_xl_streamHold~~~~xlWide18+rescueFourth18'
npm run --silent bench:hd
$env:CASES = 'v1280_xl_streamHold~~~~xlWide18+rescueShape18'
npm run --silent bench:hd
$env:CASES = 'v1280_xl_streamHold~~~~xlWide18+rescueMotion18'
npm run --silent bench:hd
~~~

The Node tests exercise the bundled HD package, actual graph construction, orientation, packed inputs, history resets and command routing with mocked GPU execution. Browser tests are needed to compile shaders and measure accuracy.

The replay emits a decision marker in the unused green and blue bytes of the first mask pixel. The red opacity bytes used by the metrics are unchanged. The following totals also appear per scene.

| Counter | Meaning |
| --- | --- |
| `hdLow18` | Frames meeting the nearly empty XL criterion |
| `hdChecks18` | Actual HD inferences |
| `hdAdds18` | Accepted fresh HD proposals |
| `hdReuse18` | Cached proposals passing the global scene test |

Accepted proposals need not change the final picture. The local color gate may suppress them or XL may already have higher opacity. Replay counters describe only the scored sequence. Use `STUDY18=speed` and `MOVE18=1` in the burst suite, then the recorded-camera call suite, to measure throughput without markers. Include both ordinary and near-empty scenes when available.
