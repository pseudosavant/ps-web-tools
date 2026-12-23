# What can a square tile save?

**Keep the crop hint experimental.** Running a smaller XL graph for a stable square saved about 16% of measured GPU time. Reserving room for gentle panning saved about 8–9%. But the smaller field of view sometimes cut into the subject, especially at the sides of the tile. Preserving the full encoder kept every visible opacity value intact and offered little consistent speedup.

This lab tests a single outgoing 1920 × 1080 camera with a protected background. The image size and WebRTC track stay the same when a viewer changes the crop. The sender always blurs or replaces the background across the whole image. No part of this experiment is enabled in the meeting.

## What happened at the edges?

The strongest direct crop improved average movement and trail scores on this test set. It also removed more of the actual foreground near the viewer's left and right edges. These scores use the same 11 clips and the centered square at both XL sizes. The last column measures lost opacity on confidently foreground pixels within the outer 120 pixels of each side of that square.

| Mask width and context | Overall | Moving | Trailing | Stable edges | Lost near sides |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1024 full | 3.18 | 25.63 | 19.35 | 1.78 | 2.46 |
| 768 center | 2.70 | 23.55 | 15.60 | 1.88 | 6.11 |
| 896 center | 2.82 | 24.38 | 17.20 | 1.88 | 4.10 |
| 1280 full | 3.14 | 24.81 | 21.34 | 1.57 | 3.64 |
| 896 center | 2.30 | 21.75 | 15.12 | 2.07 | 6.07 |
| 1024 center | 2.87 | 22.62 | 16.93 | 1.81 | 5.29 |
| 1152 center | 2.77 | 23.65 | 19.00 | 1.83 | 4.20 |

On the 1024 grid, the 768 crop improved motion in eight of the eleven clips, tied in two and worsened one. One clip accounted for a large share of the reduced trail error. Another worsened by 5.19 points. On the separate two-person challenge, moving error dropped from 17.54 to 12.50 with that crop, but the 896 crop scored 17.70. The original model missed some smaller subjects altogether. Changing context did not reliably recover them.

The [per-clip scores](measurements/region21-clips.csv) include the difficult off-center examples. The [region totals](measurements/region21-quality.csv) separate the square, its edge strips, and wider fields of view. Skipping only the decoder work matched **every 8-bit alpha value** in the supported visible band on all 576 frames at each grid. That exactness did not translate into a consistent speedup.

### Can softer compression preserve the sides?

The next pass kept XL's central pixel spacing while compressing both sides into a smaller graph. We tried both linear compression outside the guard and a smooth curve that starts at the original sampling rate. We also resized the full frame uniformly. Each independent static graph ran for 20 paired batches. The timings exclude switching and any extra memory used to keep a second shape ready.

| 1024 control and alternate shapes | GPU saved | Moving | Stable edges | Lost near sides |
| --- | ---: | ---: | ---: | ---: |
| Original | 0% | 25.63 | 1.78 | 2.46 |
| 768 linear sides | 14.3% | 24.22 | 2.04 | 5.34 |
| 768 smooth sides | 13.3% | 23.82 | 1.96 | 5.08 |
| 896 linear sides | 3.9% | 25.61 | 1.78 | 4.78 |
| 896 smooth sides | 3.6% | 24.69 | 1.87 | 4.90 |
| 768 uniform | 15.4% | 27.25 | 2.31 | 5.55 |
| 896 uniform | 5.1% | 26.42 | 1.91 | 3.53 |

This pass covered all 576 frames at 1024. The smooth curve recovered some foreground lost with the narrowest direct crop, but the wider direct crop retained more. An initial check on the first eight frames per clip at 1280 also found greater near-side loss with both peripheral compression methods. The full-frame controls avoid sharing a preference. Both reduced motion accuracy at 1024.

## GPU work at 1080p

We used an AMD Ryzen 5 5500U with integrated Radeon graphics and Low blur. These are paired medians across 24 rounds of six frames per renderer. Each row compares with the pinned XL branch at the same grid. Positive percentages mean less time. The [measurements](measurements/region21-timing.csv) include the other passes, wall times, paired gains and round counts.

| Active branch | 1024 GPU saved | 1280 GPU saved | 1024 wall saved | 1280 wall saved |
| --- | ---: | ---: | ---: | ---: |
| Skip decoder work, middle 5/8 | 3.0% | −0.4% | 1.8% | 0.2% |
| Skip decoder work, middle 3/4 | −2.5% | −1.9% | −1.7% | −2.8% |
| Compact graph, middle 5/8 | 15.7% | 16.7% | 13.8% | 13.4% |
| Compact graph, middle 3/4 | 9.1% | 8.4% | 7.5% | 5.9% |
| Compact graph, middle 85% | 7.7% | 5.7% | 5.1% | 5.0% |

The compact 5/8 branch won 22 of 24 GPU comparisons at 1024 and all 24 at 1280. The 3/4 branch won 20 of 24 on each. The smaller apparent gains on decoder-only tests vary with the run. They are comparable to the variation in the control that only clips mask opacity.

At 720p on the 1024 grid, the compact 5/8 and 3/4 branches saved 14.2% and 6.2% of GPU time. The corresponding wall savings were 10.5% and 4.7%.

It takes time to recover the cost of switching. With the 3/4 option, five intermediate frames per direction needed both networks. A halfway frame cost about 10.6 and 12.4 additional GPU milliseconds respectively. Median synchronized wall time reached 26.8 and 31.1 ms for those frames. At a hypothetical 30 fps, counting the 3.5-second hold and both fades, the crop needs to last about seven to eight seconds to recover that cost. This estimate uses paired GPU deltas. It excludes startup, viewer work and the time spent waiting for network messages.

The CPU graph recorder counted 22.79 MB of model buffers for full 1024. Adding the 768 option initially raised that to 36.16 MB. Sharing weights and work buffers cut it to 24.64 MB. The corresponding 1280 and 896 totals were 30.37, 46.04 and 32.95 MB. The two implementations produced identical output opacity at every pixel over 64 transition frames from four clips. We left permanent padded decoder borders separate because each shape needs its own initialized rows.

The [stripe checks](measurements/region21-safety.csv) covered eleven methods, both grids and two effects. Under full protection a 255-level intensity range fell to one level with Low blur and zero with replacement. The dynamic variants restored all 255 levels after the reveal. The center remained intact. This challenge tests the masking boundary only. A segmentation model can still classify a real object incorrectly.

The [first-frame probe](measurements/region21-startup.csv) shows a second cost. In two warm repeats, a fresh GPU device with preloaded weights took a median 265 and 275 ms to prepare the full model and present a validated frame. Adding the second shape increased that to 410 and 418 ms for the strongest crops. These are small samples in a reused browser with sequential initialization. They exclude downloading the model. The first load also includes module imports and a colder driver cache.

## Restoring a wider view

A smooth transition takes more than interpolating two model outputs. We froze four clips on their first frame, switched to the narrow graph and then restored full width. With six steps the largest single-pixel change reached 214 out of 255. At 1024, we counted pixels in the middle 5/8 that changed by at least 64 in one frame. The count peaked at 25,677 with the 768 crop and 47,848 with the 896 crop. The regular temporal correction kept the previous answer for too long as the two networks disagreed. The result could jump on the last step.

The [transition tests](measurements/region21-quality.csv) compare three changes. `sharedSimple` bypasses only the temporal mask correction during the intermediate frames. `sharedEase` also bypasses the detail and motion corrections. `sharedGentle` partially fades those corrections in the middle of the switch. The simple version gave the best result with a longer fade. On clips 112 and 156 at 1024, six steps reduced the peak count at or above that threshold to 278. Ten steps brought it to one. With twelve steps across the original four clips the peak count was still one at 1024. The 1280 check on the two challenging clips stayed below the threshold at every pixel. All of these are tests on a stationary input.

There is still a cost. Twelve steps keep both models running for eleven frames per direction. The six-step test on moving video also showed slightly higher moving error when bypassing the temporal correction. We would try a single graph that preserves global context while allocating more detail to the center before spending that much time on a transition. Until then, use a full mask for a full-frame reveal.

We also compared [actual blurred colors](measurements/region21-blur.csv) on the first eight frames of six clips. The decoder-only version matched every channel inside the centered square on Low at both grids and on Very Low and Very High at 1024. On Very High the wider 5/8 band had a few one-level differences. The compact versions changed small areas substantially. The worst individual channel differed from full XL by 154 levels. This is a comparison to full XL, without a ground-truth lens image.

## Tracking during a call

We combined [the viewer's actual detector](framing21-viewer.js), a square receiver, a square sender preview, and the 3/4 guard on [VCD clip 14](webcam.md). The [local adapter](region21-follow.js) observed the CSS position on each available video frame callback. The controller panned once to 8.9998% of the source width and settled. The nearest edge still had 7.2036 source pixels of margin. The receiver never sent its pan position.

With the 1280-grid model, one run displayed 29.82 and 30.13 fps in the two six-second compact windows. The same tracked square with the lease withheld displayed 29.82 and 29.49 fps. A separate run with a true full-width reveal averaged 29.41 fps while tracking and 29.91 while wide. All measured windows kept the full 1920 × 1080 stream. Short samples can count an extra frame. Playback uses the browser's total and dropped video frame counters and cannot measure physical scanout.

See the [window measurements](measurements/region21-playback.csv) for the slower trials too. The first 1024-grid tracked call varied from 22.99 to 28.16 fps. The results show that less model work does not guarantee a faster or smoother call. The sender and receiver share one machine in these tests.

We also repeated the same tracked layout in opposite orders. Four six-second windows per condition averaged 27.66 displayed fps with full processing and 28.08 with compact processing at 1024. At 1280 they averaged 29.37 and 29.86. Decoding cost at 1280 averaged 10.51 and 10.06 milliseconds per decoded frame. The full raster and frame rate stayed the receiver's responsibility. These small differences are within the variability seen between runs.

Eight [explicit wider requests](measurements/region21-events.csv) resumed full computation on the sender after 1.1 to 27.6 ms, with a median 11.35 ms. Finishing the six-frame reveal took 171 to 200 ms from message receipt. These timings end at sender submission and omit network transit and playback. The silence test resumed full work 6.504 seconds after the last grant. A full local preview prevented every reduction despite repeated positive messages from the square receiver. At steady state the positive profile cost about 145 serialized bytes per second per recipient before transport overhead. The harness adds an acknowledgment for timing.

## Which part is visible?

[Room to Meet's gallery](../../call-view.js) chooses among square, 3∶2 and 16∶9 camera tiles. A centered square showing a landscape 16∶9 camera displays its middle 56.25%. A 3∶2 tile shows 84.375%. A full-frame view needs all of it. The [layout replay](region21-layout.mjs) runs the release's gallery calculation on nine example stage sizes. Six chose a square for two people, two for four people and seven for eight people. We collected no usage statistics. The preview counts too. In a mixed group a single wide view can rule out a narrower computation for everyone.

The [lease prototype](region21.js) asks just one question about a fixed band chosen by the sender. Can the receiver's entire view stay within that band? All admitted recipients and the sender's visible preview must agree. The receiver echoes an existing stream identifier in an optional preference. A missing field means full width. No video dimensions, face locations, pan trajectory or window sizes are sent. A peer can still infer whether its offered band fits. The sender cannot rely on that answer for privacy. Cropping is an optimization and an invited viewer can request the full picture.

| Sender choice | Uses | Protected outer width per side |
| --- | --- | ---: |
| Middle 5/8 | Stable centered square | At least 12.5% |
| Middle 3/4 | Square with a bounded pan | At least 6.25% |
| Middle 85% | Square or static 3∶2 | At least 5% |

The gap between the visible area and the protected exterior retains context and a soft boundary. The 3/4 choice accommodates the [framing controller](framing21.js) across its entire travel. At a 9% pan, a square still has 7.2 source pixels of margin on the nearer side at 1080p. The receiver reserves two pixels for rounding. This bound is fixed before any face is detected. Changes in the person's position never trigger messages.

The [playback harness](region21-play.mjs) sends these small profiles over a local WebRTC data channel. It refreshes a positive answer every two seconds. Everyone must agree for 3.5 seconds. An explicit wider request restores full computation on the next submitted frame. Silence expires after 6.5 seconds. No expiry based on receipt can guarantee when a delayed packet was originally sent. A new camera, a changed session, an unknown or legacy receiver, a missing preview, an unsupported orientation, fullscreen, reduced visibility or an unbounded tracker cancels the optimization. The lab's single static source keeps a stable stream identity.

A production integration would use [admitted media profiles](../../media.js), bind the grant to a fresh opaque token on every replacement or rotation, and process refreshes before the profile deduplication return. It would invalidate the lease synchronously on membership, layout, source or visibility changes. Elect a single field width per source. Do not advertise the viewer's tracking preference. Exclude a disabled subscriber only once its video track has actually detached. A late request can briefly show blurred edges during a reveal. Keep any recording or other full-image consumer in the union.

## Computation

The [renderer experiment](region21-renderer.mjs) uses the packed XL weights from revision `b671fbf`. No training or downloads are needed in the renderer. Three approaches test different tradeoffs.

* **Skip decoder work** keeps the whole encoder. The `tile` path dispatches fewer horizontal workgroups in the last four reconstruction stages. It skips 8, 24, 56 and 128 pixels per side in their respective coordinate systems. The `panTile` and `wideTile` paths skip 0, 8, 24 and 64. Each child retains the parent samples needed for convolution and interpolation. History reads only fresh alpha values inside the guard. The final frame keeps a fully filtered exterior. `full` measures the modified decoder when all work is enabled and `overlay` changes the mask alone.
* **Run a narrower graph** keeps XL's pixel spacing in the visible area. `shared` runs 768 × 640 in place of 1024 × 640 or 896 × 768 in place of 1280 × 768. `sharedPan` reserves 896 × 640 or 1024 × 768. `sharedWide` reserves 896 × 640 or 1152 × 768. The full and compact graphs read the same full-pitch RGB input. They share temporary buffers and byte-checked identical weights. Separately initialized decoder borders and final opacity outputs stay independent. `focus` and `pan` are equivalent controls with separate working memory apart from the four shared scratch buffers. Both graphs use the original camera as the guide for final upsampling.
* **Test alternative context** uses independent static graphs. `crop` and `wide` map the same central rectangles as `shared` and `sharedPan`. `warp` and `context` preserve the central 5/8 pitch and compress the outside into the remaining grid. `smooth` and `smoothWide` use a rational curve with unit slope at the join to ease into that compression. The inverse maps the guided upsampling and blur mask back into camera coordinates. `reduced` and `balanced` resize the entire camera to the two compact widths without hints. These last two controls can be scored on the whole image.

Changes ease over six frames in either direction. A full decoder resumes immediately on a wider request. When changing between two network sizes the renderer evaluates both on the same live input for the five intermediate frames. It blends current predictions before history. It never crossfades past camera images. `sharedFull` measures the full branch and `sharedCross` measures the cost of the two simultaneous predictions.

## Checks and measurement

The [CPU tests](region21.test.mjs) cover geometry, bounded motion, expiry, stale sessions, stream changes, malformed preferences, local preview changes, and the actual dispatch dimensions of the packed model. The [browser harness](region21-bench.js) checks the exterior with black and white stripes and a deliberately hostile model result of fully opaque foreground everywhere. It tries both image replacement and Low blur, including expansion after narrow frames.

The image study reuses the [licensed video fixtures and metrics](motion20.md#test-design). Eleven clips and a separate two-person stress case each have 48 consecutive frames at 1920 × 1080 and 30 fps. They include foreground centers near 33% and 70% of the frame. Another clip has 40% of its fast-moving reference pixels outside the square. These examples have already guided experiments. They cannot establish generalization to new subjects. We score alpha inside the visible rectangle, with additional strips near the edge. The boundary classification uses the full-resolution labels before cropping. Stable-edge error and overall error average clips equally. Movement, entry and trail pool qualifying pixels. All are opacity points out of 100, lower is better. RGB differences against the original renderer measure output change, which does not establish perceptual quality.

[WebGPU timestamps](profile18.js) span the actual camera ingest and packed model, history, isolation, both blur passes, and final composite. Each synchronized batch processes six consecutive frames. Every method sees the same inputs, with alternating and rotating order after three warmup batches. Paired differences use the full-width baseline in the same round. Wall time includes submission, input upload and output presentation through the final GPU fence. These measurements do not include encoding or playback. WebGPU buffer counts cover model allocations only. They exclude texture storage, browser overhead, driver memory, caches and compilation.

For live playback the [local test](receiver19.md#local-run) uses an isolated fake camera, the real effects worker, VP8 encoding, a second browser context and an actual receiver. A video frame callback checks the pan bound. No tile coordinates go back to the sender. These runs use a single laptop and no microphone, remote relay or physical camera. They cannot establish battery life, call performance between devices or reliability over the public internet.

## Reproduction

The measurements used Edge 159.0.4402.55 and Node 25.3.0 on Windows. Use a checkout containing revision `b671fbf`. Run from `meet` with Node, Python, Git, FFmpeg, and the local Playwright and Edge paths from [the receiver setup](receiver19.md#local-run). Prepare the [round 18 recordings and labels](STUDY18.md#reproducing-the-results) outside the site. Tracked tests additionally require [the local detector build](framing21.md#reproduction) and the approved VCD clip 14. Use a fresh output folder. No model binary, camera recording, SDP or individual detector observation belongs in the published results.

~~~powershell
node --test benchmarks/hd/region21.test.mjs
node benchmarks/hd/region21-layout.mjs
$env:TEST_CAMERA = "$env:HD/round18/meeting.y4m"
$regionLab = "$env:HD/round21region"
New-Item -ItemType Directory -Force -Path $regionLab
ffmpeg -nostdin -loglevel error -n -threads 1 -filter_threads 1 -i "$env:HD/round15/data/14.mp4" -an -pix_fmt yuv420p -threads 1 -f yuv4mpegpipe "$regionLab/right.y4m"
node benchmarks/hd/region21-gpu.mjs run=smoke base=1024 'methods=base,tile,shared,sharedPan'
~~~

The [run list](measurements/region21-runs.csv) gives each invocation. Use a selection such as `p1b` for paired timings, `q1a` for labeled clips and `r7follow` for live framing. The full list includes the alternatives that did worse. Each experiment runs sequentially. The [summarizer](region21-results.py) writes numeric CSV files in the private folder by default.

~~~powershell
$runs = Import-Csv benchmarks/hd/measurements/region21-runs.csv
foreach ($trial in $runs) {
  $arguments = $trial.arguments.Split(' ')
  node "benchmarks/hd/region21-$($trial.script).mjs" @arguments
  if ($LASTEXITCODE) { throw "Failed $($trial.test)" }
}
python benchmarks/hd/region21-results.py
~~~
