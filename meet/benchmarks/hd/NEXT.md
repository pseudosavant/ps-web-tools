# Better masks at call speed

See [beta 12](MOVEMENT.md) for the later eight-scene trials and the features that shipped.

Room to Meet · December 21, 2026 · Beta 11 reference at `fde8159`

The app does not import this directory. The models here are research checkpoints. The results are local experiments on one Windows laptop with an integrated AMD Radeon 164C, Ryzen 5 5500U and Edge 159.0.4402.55. The main renderer uses WebGL 2 through ANGLE D3D11. All measurements use files in place of a camera. No ordinary calls, meeting data or live user cameras were used.

The [measurements](measurements/runs.csv) cover 142 runs across 70 case names, including 34 WebRTC trials. The most promising combination for this device was the 640 student with direct input at 720p. It displayed 29.59 fps in a 30-second call. The 448 student with hardware H.264 was the closer match to 30 fps at 1080p. Neither model is ready to replace the default across devices.

## Findings

The same Longpipe Small architecture can produce better edges. Training its decoder at the exact inference size mattered. At 448 × 256 the new XL-assisted decoder reduced both outline error and missing foreground on fresh portraits. The 640 × 384 decoder improved overall motion accuracy, but could cut into raised arms. XL at 1024 × 640 recovered most of the remaining detail at a significant frame rate cost. None of the students consistently beat full XL.

The [Google HD segmentation report](https://research.google/blog/high-definition-segmentation-in-google-meet/) describes a 512 × 288 model and reports segmentation time on different hardware. [Google's background effects article](https://research.google/blog/background-features-in-google-meet-powered-by-web-ml/) describes color-guided upsampling and weighted background blur. These suggest useful design ideas. The Google measurements and ours use different scenes, metrics and hardware. We have no matched test against a current Meet call.

For a reproducible public comparator we ran [Google's MediaPipe Selfie weights in Longpipe](https://longpipe.dev/docs/benchmarks/) on the same inputs. The 256 × 256 square version scored 8.642% outline error and 2.093% whole-image error on the portraits. The 256 × 144 landscape version scored 13.946% and 5.025% respectively on motion. The 640 student beat those scores. We used our own postprocessing throughout, including a refiner trained on Longpipe output. That can favor Longpipe. Neither public model establishes how the current Google Meet service would perform.

## Portraits

We set aside 40 new P3M photos and checked for duplicates with all 250 earlier photos. We froze training and selected checkpoints on 20 separate validation photos. The main comparisons used the beta starting configuration, both training sizes, matched supervision controls, a larger model and full XL. See [each photo](measurements/portraits.csv) and [paired estimates](measurements/intervals.csv).

| Model | Outline | Whole image | Missing foreground | Excess background |
| --- | ---: | ---: | ---: | ---: |
| Beta starting mask, Small 448 | 7.533% | 1.297% | 0.858% | 0.593% |
| 448 with labels | 7.247% | 1.162% | 0.452% | 0.537% |
| 448 with XL and labels | 7.112% | 1.126% | 0.405% | 0.510% |
| Small 640 without training | 6.567% | 1.216% | 1.010% | 0.393% |
| 640 with labels | 6.339% | 1.038% | 0.523% | 0.318% |
| 640 with XL and labels | 6.400% | 1.041% | 0.497% | 0.332% |
| Small 640 with rank 8 compression | 6.618% | 1.221% | 1.010% | 0.393% |
| Medium 512 | 6.460% | 0.865% | 0.110% | 0.476% |
| XL 1024 | 5.669% | 0.697% | 0.128% | 0.138% |
| Full XL 1280 | 5.103% | 0.619% | 0.147% | 0.089% |

Each column measures opacity error on a 0 to 100 scale. Lower is better. Each photo counts equally. Outline means absolute error within an 18-pixel square radius of the 50% boundary on a common grid capped at 1080p. Missing and excess measure opacity lost in the foreground interior or added in the background interior. Confident interiors use labels at least 250 or at most 5 out of 255. Excess is a warning about background left sharp. It cannot measure whether private information is legible. The model widths describe the internal mask. Output here is capped at 720p with portrait support. All main rows include the learned edge refinement.

The 448 student improved outlines on 26 of 40 photos versus the starting mask. Against labels alone, the teacher helped on 28 of 40. The mean difference was −0.135 percentage points with a paired 95% bootstrap interval of −0.236 to −0.056. At 640 the label-only model scored slightly better on outlines. The XL-assisted student improved on the untouched 640 model by 0.168 points, with an interval of −0.499 to +0.191. The 640 student beat the starting mask on 34 photos and closed 47% of its mean outline gap to full XL. XL 1024 closed 77% and beat the starting mask on 38. These intervals use 10,000 paired draws with replacement. They cover sample variation only. We did not adjust for the many exploratory comparisons.

## Real human motion

The four held-out sequences contain real human movement over composited backgrounds. We tested 30 consecutive frames per scene at 1280 × 720. We reset mask history only at scene boundaries. The runner supplies the source clock so PNG decode and test instrumentation cannot reset the smoothing between frames. Each clip counts once in the mean. These clips do not represent 120 independent people.

| Configuration | Outline | Whole | Missing | Excess | Change error | Fast pixels |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Beta starting mask | 8.883% | 1.942% | 1.421% | 1.224% | 9.822% | 16.567% |
| 448 with XL and labels | 7.474% | 2.018% | 0.425% | 1.785% | 8.022% | 14.092% |
| 448 with labels | 7.579% | 2.032% | 0.459% | 1.781% | 8.111% | 14.111% |
| Small 640 unchanged | 7.311% | 2.365% | 2.298% | 1.632% | 8.801% | 13.986% |
| 640 with XL and labels | 6.927% | 1.847% | 1.632% | 1.230% | 8.320% | 13.623% |
| 640 with labels | 7.001% | 1.843% | 1.665% | 1.209% | 8.396% | 13.795% |
| Medium 512 | 9.465% | 3.713% | 3.531% | 2.838% | 9.656% | 14.942% |
| XL 1024 | 5.946% | 1.826% | 0.561% | 1.707% | 7.013% | 11.146% |
| Full XL | 5.182% | 2.009% | 0.231% | 2.106% | 6.123% | 9.639% |

The motion boundary radius is 12 pixels. Change error measures how far the predicted frame-to-frame opacity change differs from the labeled change in the union of the two edge bands. Fast pixels are those with a label change of at least 64/255 within that union. Their score is absolute opacity error in the new frame. [Per-scene scores](measurements/video.csv) also report residual change where the label changed by at most 2/255.

The raised-arm scene exposed a tradeoff. The beta dropped 5.36% of interior foreground opacity. The 448 student dropped 1.41%, the 640 student 6.35% and full XL 0.87%. Full XL also retained 4.80% of the background in that scene. On the thumbs-up scene the 448 student retained 4.24%, versus 2.12% for the beta. A better average silhouette can still leave more of a room in focus.

## What we tried

### Deeper knowledge distillation

The [first study](DISTILLATION.md) trained the final two convolutions. This study trained the bottleneck, both decoder blocks, the final upsampling projection and the two output convolutions. That is 184,528 active parameters. The feature extractor stayed fixed. The result uses the same inference graph. Each model can replace weights in the original file. The lab instead stores a lossless gzip of FP16 bit differences, about 245 KB per student. Loading reconstructs the original training checkpoint exactly. These are storage savings, separate from inference time.

We extracted encoder tensors from the actual GPU graph. The initial PyTorch replicas differed from GPU opacity by 0.000035 at 448 and 0.000029 at 640 on average, on a 0 to 1 scale. We used all 160 training frames, grouped by orientation. Both paired fits use the same batches, an Adam learning rate of 0.000025 with cosine decay, gradient clipping at 0.1, and five epochs of 80 updates. A smooth absolute error and a small binary cross-entropy term train the predictions. A prior penalty discourages drifting from correct, confident pixels. Teacher weight reaches 60% when the refined XL prediction matches the human label and falls on disagreements. The control sets teacher weight to zero.

We selected the lowest validation outline error plus twice the whole-image error plus excess background. The 640 fits selected step 120 and the 448 fits step 160. Raw pre-refinement validation errors at 640 fell from 8.367% to 7.944% with XL. At 448 they fell from 10.695% to 10.056%. Transferring the 640 fit directly to 448 instead worsened the final rendered validation outline from 8.528% to 8.996%. This motivated separate fits. The prior six-image edge refiner was identical for the main comparisons. The students also used fused rendering. A control using the original Small weights changed motion outline error by less than 0.001 points when fused.

### Network compression

The 32-channel layer before the last spatial convolution is expensive to upsample. We projected its features to 4, 8 or 12 channels on the smaller grid before resizing. We compared ordinary singular value decomposition, a fit weighted by activation statistics, and an alternating least squares fit to the actual responses of 40,960 interpolated neighborhoods. The last method includes interactions between nearby pixels. This follows the motivation of [distribution-aware compression](https://proceedings.neurips.cc/paper_files/paper/2025/hash/7f6901ebab786e43b21530328fc989ca-Abstract-Conference.html) with our own patch regression.

At rank 8 the three methods scored 9.094%, 9.112% and 8.584% validation outline error at 448, respectively. The uncompressed baseline was 8.528%. Rank 4 with the patch fit scored 8.944% and rank 12 scored 8.531%. Rank 8 at 640 lost 0.051 points on the fresh portraits. The projection reduces arithmetic in one section of the model and adds a dispatch. We do not infer whole-model speedup from its parameter count.

### Shader work and frame reuse

We measured dropping the standalone output that the wrapper never consumes, specializing WebGL shaders for fixed shapes, and combining bilinear upsampling with the following convolution. The last step uses filtered texture lookups directly. It saves two intermediate passes on XL and one on Small. Specialization can take several seconds to compile at first use. It is sensitive to the driver and the shader cache. The prototype creates generic programs before specializing them, so its startup cost needs work.

A 61-parameter edge correction uses one bilinear lookup for confident pixels and five for ambiguous ones. Training used 384,000 uncertain pixels. On validation the XL-assisted correction scored 8.557% outline error at 448 versus 8.672% for labels alone and 8.528% for the current refiner. Early exits preserved the rounded outline score using the original correction.

We also alternated full semantic inference with fresh local features and reused deeper activations. This was a poor trade for motion. On XL 1024 the error at fast pixels rose from 11.15% to 23.03%. On the label-trained 640 it rose from 13.80% to 23.34%. Reject this approach without motion compensation.

The eight-sample blur decodes light before downsampling. On alternating one-pixel black and white stripes at Low, the ideal mean light is 0.5. The standard filter delivered 0.2122, the eight-sample filter 0.4969 and the sixteen-sample reference 0.5029. The three measured line spreads were all about 5.1 pixels. This is a stress chart for brightness preservation. It cannot establish a preference on real portraits.

### What changed in the blurred picture

We also rendered Low blur on all 40 portraits. The reference uses the labeled opacity, excludes foreground colors from the blur and filters at the evaluation resolution in linear light. These are mean absolute differences in 8-bit RGB values per channel. Foreground compares against the original subject. The other two columns compare against the reference. A value of 1 means one level out of 255. This test includes scaling, mask and compositing errors. It does not measure perceived attractiveness.

| Case | Outline RGB | Background RGB | Foreground RGB |
| --- | ---: | ---: | ---: |
| Starting configuration | 4.352 | 0.849 | 2.604 |
| Fused Small with eight light samples | 4.343 | 0.850 | 2.604 |
| 448 with XL and labels | 4.380 | 0.835 | 2.607 |
| 640 with XL and labels | 4.140 | 0.818 | 2.622 |
| XL 1024 | 4.018 | 0.783 | 2.591 |
| Full XL | 3.887 | 0.783 | 2.593 |

The 448 student's lower mask error did not carry through to a better average rendered edge. At 640 the edge improvement was about 5% in the picture, compared with 15% in the mask. The change to light sampling alone looks much less compelling here than in the stripe test. These are pre-encode results. Video compression can obscure an improvement this small.

We reran both students with direct GPU input. The normal path resizes the input to the output dimensions before inference. Direct input keeps the original texture up to 1080p and renders to the same 720p output. At 640, outline error fell from 6.400% to 6.344% and the edge RGB error fell from 4.140 to 4.069. At 448, outline error was 7.107% and edge RGB error was 4.319. The 640 direct result is a 15.8% mask error reduction and a 6.5% rendered edge error reduction from the starting configuration. Input here is still derived from photos. Camera texture formats, driver transfers and motion can change the result.

### Work per frame

Each cell below is a median in milliseconds per 720p frame, computed across batches of eight frames. The second pass reversed the order. We used the same still input, bitmap output and explicit GPU completion checks. This measures the effect pipeline without video encoding, transmission or a display deadline. The two medians show short-run variability. They are not isolated neural network latency.

| Case | First pass | Reverse pass |
| --- | ---: | ---: |
| Starting configuration | 8.88 | 7.91 |
| Same weights with fusion and specialization | 7.81 | 7.56 |
| 448 student with fusion and specialization | 7.36 | 7.05 |
| Same 448 student with eight light samples | 7.44 | 7.32 |
| Small 640 with fusion and specialization | 12.26 | 12.21 |
| Small 640 with rank 8 patch fit | 11.49 | 11.38 |
| XL 1024 with fusion and specialization | 19.13 | 18.94 |
| Full XL without these optimizations | 29.81 | 28.84 |
| Full XL with fusion and specialization | 26.51 | 26.04 |

The rank 8 case used specialized shaders without the same fusion, so the two 640 rows compare complete alternatives. The 640 students and stock 640 use the same graph. Changing the values of dense weights alone should have very little effect on cost. The 448 result warrants a trial of the shader changes with unchanged weights. Cold initialization took 2.56 seconds for specialized Small and 4.26 seconds for reduced XL in this pass. On the reverse pass both were under 0.8 seconds.

The existing WebGPU implementation measured 21.15 ms for Small and 78.75 ms for full XL in a separate short screen. Specialized WebGL measured 8.06 and 28.63 ms respectively in another pass. These paths use different kernels and compositors. The driver, warmup and other system activity matter. We would keep WebGL on this device. The earlier `screenCost` run overlapped CPU training and is included only as an exploratory record.

## What reaches the viewer

Two isolated Edge contexts used a WebRTC connection on the same PC with no ICE servers. The sender had a local preview, Low blur, a 30 fps cap and a 3.5 Mbps ceiling. The fixed experimental pipelines used bitmap output. The default codec was VP8. We measured the receiver after two seconds of warmup. Displayed fps uses the change in total playback frames minus dropped frames. Decoded fps uses inbound RTP stats. The CSV also records frame callback cadence and gaps. A callback can be missed under load. The sender's encoded rate is approximate because the final stats query follows the receiver query. These counters do not measure glass-to-glass latency or a physical camera. Short intervals can produce counts just over 30.

The [individual runs](measurements/runs.csv) use the [earlier camera fixtures](README.md#reproduce). The talking clip loops three seconds of 848 × 480 webcam footage scaled up to 1080p. The second source pans over a high-resolution photo at 1920 × 1080. Fixed 720p trials lasted 9.7 seconds after warmup and reversed the model order between sources.

| Model | Speaker decoded | Speaker displayed | Pan decoded | Pan displayed |
| --- | ---: | ---: | ---: | ---: |
| Beta starting configuration | 29.76 | 29.56 | 29.55 | 26.88 |
| 448 student, fused | 29.76 | 28.52 | 29.03 | 26.77 |
| 640 student, fused and specialized | 28.52 | 27.91 | 30.07 | 28.73 |
| XL 1024, fused and specialized | 28.22 | 25.23 | 27.90 | 25.43 |
| Full XL, fused and specialized | 18.53 | 16.57 | 16.78 | 14.82 |

For the 8.7-second exploratory speaker trials, feeding the full camera texture directly to the GPU gave 29.62 displayed fps with the 640 student. At 448 direct input scored 27.72 compared with 30.08 for the normal specialized student. Hardware H.264 reached 28.13 on XL 1024, 26.17 on the 640 student and 28.70 on the 448 student. Timing varies with encoder and scene.

The fixed **1080p** pan was harder for the larger models. All trials kept 1920 × 1080 at the receiver. With VP8 the beta starting configuration displayed 29.47 fps, the specialized Small 28.30, the 640 student 18.60 and XL 1024 only 13.71. With AMD hardware H.264 the 448 student displayed 28.54 and the 640 student 26.16. These were 10.2 and 10.5 second trials respectively. They do not establish sustainable 1080p at 30 fps.

### Longer call check

Each row is a 30-second measurement of the talking loop after warmup. The live rows run the app's adaptive WebGL effect. Other rows use fixed mask sizes. The gap column is the 95th percentile of the receiver's video callback intervals. The last column counts intervals of at least 100 ms. Callbacks can lag even when frames reach the display. The receiver kept the stated output height throughout these trials.

| Output and path | Codec | Decoded fps | Displayed fps | Gap, ms | Long gaps |
| --- | --- | ---: | ---: | ---: | ---: |
| 720p live beta | VP8 | 29.79 | 27.66 | 66.6 | 0 |
| 720p fixed starting configuration | VP8 | 29.69 | 29.52 | 50.4 | 2 |
| 720p specialized 448 student | VP8 | 29.76 | 26.96 | 66.7 | 2 |
| 720p specialized 640 student | VP8 | 29.19 | 28.85 | 66.5 | 1 |
| 720p direct GPU input, 640 student | VP8 | 29.69 | 29.59 | 50.1 | 1 |
| 720p XL 1024 | H.264 | 28.82 | 27.42 | 66.8 | 6 |
| 1080p live beta | VP8 | 28.96 | 28.39 | 66.6 | 6 |
| 1080p specialized 448 student | H.264 | 29.95 | 29.45 | 66.6 | 0 |
| 1080p specialized 640 student | H.264 | 23.39 | 19.79 | 133.2 | 69 |
| 1080p repeat 640 student | H.264 | 28.42 | 27.65 | 66.7 | 12 |
| 1080p repeat 448 student | H.264 | 29.42 | 28.95 | 66.6 | 1 |

We reversed the two 1080p H.264 cases and loaded the packaged checkpoints for the repeats. The 640 student varied by almost eight displayed frames per second. It discarded 89 input frames in the first trial and 16 in the second. The 448 student stayed closer to the target in both trials. Codec, startup order and load all matter. These comparisons do not isolate the effect of changing a model from that of changing the encoder.

The 640 direct path is promising because it delivered better edges at nearly the same displayed rate as fixed Small. Its 0.07 fps lead over that control is too small to interpret. It took 3.11 seconds to show the first local frame compared with 1.85 for the live 720p beta in this order. The specialized 448 student generated 30 frames per second but displayed fewer than 27. This is why a faster shader or a smooth local preview alone is insufficient. These runs do not include sustained phone temperatures, other meeting features, multiple senders or network loss.

## Recommendations

1. **Test 640 direct input at 720p first.** Compare the student with unchanged Small at the same 640 resolution. Include the labels-only fit. Most of the portrait improvement came from resolution. Keep the normal 448 path available under pressure. Keep 1080p optional.
2. **Optimize the 448 path independently.** Try fusion first, then specialization if shader compilation can happen without delaying the first protected frame. Compare the same weights and codec in alternating order. Keep the camera paused if effects fail.
3. **Keep XL 1024 as a quality target.** It greatly improves hair edges, but can preserve more background during motion. It also costs over twice as much as optimized Small on this laptop. Recheck both hand coverage and background leakage before any default change.
4. **Train on movement next.** Use a separate video training set. Compare the current independent predictions with a small recurrent state as in [Robust Video Matting](https://arxiv.org/abs/2108.11515) and selective reuse in stable regions inspired by [MatAnyone](https://arxiv.org/abs/2501.14677). Keep fresh local evidence on moving boundaries. Penalize both lost fingers and mistakenly sharp backgrounds. Test new people and rooms with real camera noise, fine hair, changing light and moving objects. Keep these four clips as regression tests. These are proposed extensions. We did not run either paper's model.

## Sources and test design

Jizhizi Li, Sihan Ma, Jing Zhang and Dacheng Tao. [Privacy-Preserving Portrait Matting](https://arxiv.org/abs/2104.14222). ACM Multimedia 2021. The [P3M project](https://github.com/JizhiziLi/P3M), [release agreement](https://jizhizili.github.io/files/p3m_dataset_agreement/P3M-10k_Dataset_Release_Agreement.pdf) and [mirror](https://huggingface.co/datasets/nobg/P3M-10K) describe the underlying data. The source JPEG previews include compressed masks. We used the same training and validation rows as [the first study](DISTILLATION.md), and test rows 90 to 129 inclusive from P3M_500_NP. The new test has 17 landscape and 23 portrait frames. The image and label hashes were unique across the 290 images. Repeated identities remain possible. This is a diagnostic subset, unsuitable for comparing with published leaderboard scores.

Lehan Yang, Jincen Song, Tianlong Wang, Daiqing Qi, Weili Shi, Yuheng Liu and Sheng Li. [VRMDiff](https://arxiv.org/abs/2503.10678), 2025. [VRM-10K](https://huggingface.co/datasets/xsourse/VRM-10K), revision f13afb2a856c96694b89b34d49584d834077c6bd, [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). The people and labels originate from [VideoMatte240K](https://grail.cs.washington.edu/projects/background-matting-v2/) with Storyblocks footage, the backgrounds from [DVM](https://github.com/nowsyn/DVM), and the source captions from [Tarsier](https://github.com/bytedance/tarsier). We used this data for local noncommercial evaluation only. No training used these videos.

The four sequences are test IDs 10, 23, 53 and 60. They show a thumbs-up and peace sign, a speaking person gesturing, raised arms, and a hard hat and white coat. The most active second per clip was chosen using the labels alone. Starts were 80, 61, 0 and 90 respectively. Identical crops and bilinear scaling were applied to the frame and human opacity annotation. This gives close framing. Some clips contain less than native 720p detail. We checked frame times and opacity alignment, including nearby frame offsets.

The trained parameter files derive from [Longpipe](https://longpipe.dev/docs/architecture/). See the [source license](../../vendor/background-effects/longpipe/LICENSE) and [weights license](../../vendor/background-effects/longpipe/WEIGHTS_LICENSE). The repository includes the new parameter differences and small factors. It excludes the training data, evaluation images, recordings, extra Longpipe tiers and Google model files.

## Reproduction

The `name` column in [runs.csv](measurements/runs.csv) matches a case in [experiments.mjs](experiments.mjs) or [run.mjs](run.mjs). The most useful comparisons are below. Widths refer to segmentation, independent of the outgoing video dimensions.

| Case | Model and input |
| --- | --- |
| `detailed` | Fixed beta starting mask at 448, learned refinement and Low blur |
| `retuned`, `retunedLabels` | 448 students trained at 448 with or without XL |
| `nativeFast`, `nativeDirect` | 448 student with specialized shaders, standard or direct upload |
| `small640`, `pack640` | Unchanged Small at 640, standard or optimized shaders |
| `packDeep`, `packLabels` | 640 students trained at 640 with or without XL |
| `wideDirect` | Same weights as `packDeep` with direct upload |
| `pack1024`, `packXL` | XL at 1024 and 1280 with optimized shaders |
| `native264HD`, `wide264HD` | 448 and 640 students with 1080p video and H.264 |

The `pilot`, `fastfit` and `fitNext` groups are development trials on the validation set. The test columns in [portraits.csv](measurements/portraits.csv) contain per-photo outline errors. The numbers in [video.csv](measurements/video.csv) are scene averages. No personal identifiers, camera captures or source photos are stored in the measurement files.

Run from the meet folder with the same local Playwright setup, camera files and manifest schema as [the HD lab](README.md#reproduce). Use an external working folder for fixtures and results. The runner reads the included students by default. Setting `DEEP` and `DEEP_NATIVE` overrides them with full JSON files. Setting `LAB` overrides the rank experiments with locally fitted factors. For XL, Medium or Large set the corresponding environment variable to its [Longpipe 0.0.5](https://cdn.longpipe.dev/models/v/0.0.5/manifest.json) f16 file. The runner verifies their hashes.

For the public comparators place [square](https://cdn.longpipe.dev/models/mediapipe/selfie/v1/mediapipe_selfie_segmenter.f16.bin) and [landscape](https://cdn.longpipe.dev/models/mediapipe/selfie/v1/mediapipe_selfie_segmenter_landscape.f16.bin) in `LAB` under their original filenames. Run `selfieSquare` in the mask suite and `selfieLandscape` in the video suite. Each case loads only the required weights. Clear `LAB` to use the checked-in rank factors again.

```powershell
$env:FIXTURES_ROOT = 'C:/local/next-data/test'
$env:OUTPUT = 'bitmap'
$env:SUITE = 'mask'
$env:CASES = 'detailed,retuned,retunedLabels,small640,packDeep,packLabels,patch8wide,mid,pack1024,packXL'
npm run --silent bench:hd

$env:SUITE = 'quality'
$env:CASES = 'detailed,pack8,retuned,packDeep,pack1024,packXL'
npm run --silent bench:hd
$env:CASES = 'wideDirect,nativeDirect,packDeep'
npm run --silent bench:hd

uv run --no-project --with numpy --with pillow --with pyarrow python benchmarks/hd/prepare-next.py C:/local/test-00000-of-00018.parquet C:/local/next-data/video
$env:FIXTURES_ROOT = 'C:/local/next-data/video'
$env:SUITE = 'video'
$env:CASES = 'detailed,retuned,retunedLabels,small640,packDeep,packLabels,mid,pack1024,packXL,pack1024Half,packLabelsHalf'
npm run --silent bench:hd

$env:SUITE = 'call'
$env:DURATION_MS = '9700'
$env:CASES = 'detailed,retuned,packDeep,pack1024,packXL'
npm run --silent bench:hd

$env:DURATION_MS = '30000'
$env:CASES = 'live720,wideDirect,hd264,nativeFast,detailed'
npm run --silent bench:hd
$env:CASES = 'packDeep,live1080,native264HD,wide264HD'
npm run --silent bench:hd
$env:CASES = 'wide264HD,native264HD'
npm run --silent bench:hd
```

The video fixture script needs FFmpeg and ffprobe. For `cost`, point `FIXTURES_ROOT` at the original development directory containing photo 6. Its measurements include upload, inference, compositing, transfer and a GPU fence every eight frames. Two warmup batches precede measurement. For `optics`, choose `lens,light8,lensFine`. To save comparison crops use `SAMPLES_DIR` pointing outside the site. Restrict photos with `PHOTO_ROWS` as a comma-separated list if needed.

To refit, first run both `teach.mjs` passes from [the previous study](DISTILLATION.md). The following commands use the same Python 3.12 environment with PyTorch, NumPy and Pillow. The lab ran on CPU PyTorch 2.16.0. Use distinct paths for each shape.

```powershell
$env:LAB = 'C:/local/experiments'
$env:DEEP = 'C:/local/decoder640'
$env:DEEP_WIDTH = '640'
node benchmarks/hd/deep-cache.mjs
python benchmarks/hd/deep.py --control
$env:DEEP_NATIVE = 'C:/local/decoder448'
$env:DEEP = $env:DEEP_NATIVE
$env:DEEP_WIDTH = '448'
node benchmarks/hd/deep-cache.mjs
python benchmarks/hd/deep.py --control --name deepNative --control-name nativeLabels
$env:DEEP = 'C:/local/decoder640'
python benchmarks/hd/compress.py
python benchmarks/hd/fast-detail.py
```

The fast detail trainer writes coefficients to `DISTILL_ROOT` unless `FAST_DETAIL_OUT` is set. The compression script writes factors under `LAB`. Running `node benchmarks/hd/checkpoints.mjs` explicitly rewrites the four research checkpoints in `students/` and verifies the round trip. The app uses none of these files. The [summary script](summarize.py) reads named JSON-line logs from `LAB` and builds CSVs under its `measurements` subdirectory. Use the test column in [runs.csv](measurements/runs.csv) as the log basename.
