# Can a smaller model match XL at 30 fps?

December 21, 2026 · Room to Meet beta 11 · Edge 159.0.4402.55 · Windows · Ryzen 5 5500U · integrated Radeon 164C · WebGL 2 via ANGLE D3D11

**Keep the beta 11 model.** The best student selected on validation recovered about 15% of the gap in outline accuracy between the beta starting configuration and full XL. Increasing the input resolution accounted for almost all of that gain. The student also removed more of the person and left more background in focus. The app never loads these experimental weights. All training used local research fixtures.

## What changed when XL taught Small?

We used Longpipe XL at 1280 × 768 with the same learned edge correction as the beta. The teacher provided soft opacity estimates, including partial transparency near edges. We measured the final result against human labels. Copying a teacher's mistakes earns no credit.

Each candidate received a 720p image. The dimensions in the table describe the internal model input. For portraits the width and height swap. All rows use WebGL 2 and the learned edge correction except the plain XL control. The beta reference fixes Small at its starting desktop size so load adaptation cannot change which model we compare.

| Model on 40 unseen photos | Outline error | Whole image | Missing foreground | Excess background |
| --- | ---: | ---: | ---: | ---: |
| Beta starting mask, Small 448 × 256 | 9.6293% | 1.5937% | 3.4567% | 0.2882% |
| Small 672 × 384, unchanged weights | 9.1872% | 2.1055% | 4.6565% | 0.4936% |
| Small 672 × 384, human labels only | 9.1520% | 2.1118% | 4.7111% | 0.4847% |
| **Selected student, Small 672 × 384 with XL and labels** | **9.1541%** | **2.1134%** | **4.7187%** | **0.4833%** |
| Small 640 × 384, unchanged weights | 8.8603% | 1.8958% | 3.1853% | 0.5731% |
| Small 640 × 384 with XL and labels | 8.8102% | 1.8947% | 3.2331% | 0.5580% |
| XL 960 × 576 | 8.1164% | 1.0043% | 2.5240% | 0.0919% |
| XL 1280 × 768, no learned refinement | 7.0609% | 1.5127% | 2.2832% | 0.0970% |
| **XL 1280 × 768 teacher** | **6.3813%** | **1.4445%** | **2.2682%** | **0.0974%** |

All four columns are errors in opacity on a 0 to 100 scale. Lower is better. We compared the output with each annotation on a common grid capped at 1080p. Outline error is the mean absolute difference within 18 pixels of a transition across 50% opacity, using a square neighborhood. Whole image uses all pixels. Missing and excess measure one-sided errors in the remaining foreground and background interiors, at labels of at least 250 or at most 5 out of 255. Each photo has equal weight. These scores measure masks before encoding. They cannot establish privacy or perceived blur quality.

The student beat the starting mask on 30 photos and full XL on six. Its largest outline error was 42.76% versus XL's worst of 17.38%. The 640 variant did better on outlines here than the selected 672 variant, but kept still more of the background. The selection was frozen on validation before scoring the 40 photos.

| Paired outline error, selected student minus control | Mean difference in percentage points | 95% bootstrap interval |
| --- | ---: | ---: |
| Beta starting mask | −0.475 | −1.366 to +0.595 |
| Same size with unchanged weights | −0.033 | −0.065 to +0.002 |
| Same size with labels only | +0.002 | −0.001 to +0.006 |
| Full XL teacher | +2.773 | +1.251 to +4.669 |

These exploratory intervals use 10,000 paired resamples of the 40 photos, with replacement. They quantify variation over photos, without correcting for multiple comparisons or variation in training. The test gives no convincing evidence that adding XL helps over human labels alone. The student still has about 43% more outline error than full XL.

## Three ways to transfer knowledge

1. **Combine two predictions.** A 12-input network with 20 hidden units combined Small at 448 × 256 and 640 × 384. It saw 831,383 training locations sampled from edges, disagreements and uniform regions. The features included neighboring opacity at distances of 3, 16 and 48 pixels. After 22 epochs, the XL-only, mixed and label-only losses gave validation outline errors of 7.636%, 7.654% and 7.719%. Plain Small at 640 scored 7.074% in one pass. XL affected sample selection even for the label-only loss in this experiment.
2. **Correct a single prediction.** A four-layer convolutional network with 1,756 parameters used image luminance and the 640 mask at half resolution. The first fit ran 1,500 steps with a 35% teacher weight. A gated version ran 2,250 steps with 25%. The two scored 7.381% and 7.145%. Neither justified the extra GPU passes.
3. **Change the decoder itself.** We exported frozen Small activations from the browser and reproduced its last two convolutions in PyTorch. Before fitting, the mean absolute opacity difference from the GPU was 0.00002145 on a 0 to 1 scale. We updated 624 parameters in those layers, then packed the weights back into the existing FP16 GPU layout. Inference needs no extra passes. We used 4,480 aligned patches, a 40 × 40 output with a 24 × 24 scored center, batches of 20 and 1,400 Adam steps with cosine decay. The teacher's weight starts at 60% and falls where it disagrees with the label. The matched control uses the same patches without XL supervision.

At 640 × 384 the decoder scored 6.992% with XL and 6.997% without. The best original checkpoint came after just one step. Continued training caused drift. A second fit with a lower learning rate and an explicit penalty for changing confident areas scored 7.040% with XL and 7.045% without. Small changes to the last layers alone had limited value.

We tried input widths from 448 to 896. The selected decoder at 672 × 384 scored 6.934% at the outline, 0.810% across the frame and 0.262% excess on the 20 validation photos. At 768 × 448 the outline improved to 6.320%, but excess reached 1.065%. The lower excess at 672 motivated the choice. Several difficult test photos exposed larger errors than validation predicted.

## Motion and call performance

We translated three development images in six 13-frame sequences at 720p, with 4 or 16 pixels of horizontal motion per frame plus vertical motion. We aligned consecutive frames using the known displacement. Jitter is the mean absolute change in opacity around the outline after alignment. All candidates computed 78 fresh masks. This test isolates movement across the pixel grid. It does not cover independently moving hands, changing hair or occlusion.

| Configuration | Slow error | Slow jitter | Fast error | Fast jitter |
| --- | ---: | ---: | ---: | ---: |
| Beta starting mask | 6.061% | 2.202% | 5.921% | 2.947% |
| Small 672 | 4.872% | 1.681% | 4.803% | 1.827% |
| Student 672 | 4.785% | 1.667% | 4.720% | 1.811% |
| XL 960 | 5.261% | 1.804% | 5.530% | 2.021% |
| Full XL | 4.621% | 1.390% | 4.544% | 1.254% |

### What the other participant saw

The [individual measurements](distillation-measurements.csv) include each photo's outline score and all call runs. The call test used two Edge contexts on one PC, a local preview, Low blur, direct frame input, bitmap output and a local WebRTC connection. VP8 used libvpx, a 3.5 Mbps limit and a preference to maintain resolution. The 30 fps sources were a short speaking clip scaled up from 848 × 480 and a 1920 × 1080 moving crop of a photo. Both looped. There was no physical camera, phone or internet path in this test.

The five fixed configurations ran in order on the speaker and in reverse on the pan. Each trial lasted 7.8 seconds after a two-second warmup. For the first three rows we repeated the pan twice in opposite orders. The table uses the median of those three runs per metric. XL rows and speaker columns have one trial each. Decoded fps uses inbound RTP stats. Displayed fps uses the playback counter minus dropped frames. Counting over a short interval can give values just over 30.

| 720p output | Speaker decoded | Speaker displayed | Pan decoded | Pan displayed | Pan displayed range |
| --- | ---: | ---: | ---: | ---: | ---: |
| Beta starting mask | 29.56 | 29.44 | 29.07 | 28.94 | 26.12 to 29.19 |
| Small 672 | 29.40 | 29.02 | 24.08 | 22.80 | 19.07 to 25.73 |
| Student 672 | 30.10 | 29.97 | 24.96 | 23.68 | 20.35 to 25.61 |
| XL 960 | 25.35 | 23.94 | 16.51 | 14.34 | Single trial |
| Full XL | 13.31 | 11.78 | 14.34 | 13.32 | Single trial |

In a separate 30-second speaker run the student processed 29.30 fps. The receiver decoded 27.69 and displayed **27.16 fps**. Even though changing only the weights preserves the GPU work per frame, the call rates varied across trials. Small differences between the two 672 cases are within this variation.

At **fixed 1080p** the student displayed 14.31 and 19.59 fps on the pan. The 448 starting mask displayed 17.50 and 23.98. Those were two 12.5-second trials each in opposite orders with no downshift. All fixed-resolution trials maintained their requested receiver height. Separately, the actual adaptive beta 11 pipeline displayed 29.88 fps in a 10.4-second 720p test. With the HD ceiling enabled it stepped down to 720p and displayed 29.40 fps.

**Next experiment.** Give a student access to a wider view of the scene. Train earlier layers on varied, labeled video with movement and hard background examples. Keep a control trained on identical data without the teacher. Use new holdout clips, compare whole-person and background mistakes alongside outline stability, and measure sustained receiver performance. For more powerful hardware, XL at 960 × 576 is also worth timing. Its whole-image error here was lower than full XL's, but it still missed 30 fps.

## Data and reproduction

Jizhizi Li, Sihan Ma, Jing Zhang and Dacheng Tao. [Privacy-Preserving Portrait Matting](https://arxiv.org/abs/2104.14222). ACM Multimedia 2021. See the [project](https://github.com/JizhiziLi/P3M), [release agreement](https://jizhizili.github.io/files/p3m_dataset_agreement/P3M-10k_Dataset_Release_Agreement.pdf) and [dataset mirror](https://huggingface.co/datasets/nobg/P3M-10K). The included decoder parameters derive from Longpipe Small under the [Longpipe weights license](../../vendor/background-effects/longpipe/WEIGHTS_LICENSE).

We used JPEG photo and mask previews at mirror revision `aaf6d9e153512212d180890b722a704b250aeb93`. The compression and subset sizes preclude official benchmark comparisons. Training used face-blurred photos. The validation and test photos have unblurred faces. We checked dimensions, decoding, edge alignment, photo and mask hashes, and perceptual similarity against earlier fixtures. Distinct images do not guarantee distinct people.

| Directory | Split | Zero-based inclusive rows | Count |
| --- | --- | --- | ---: |
| training | train | 500 through 659 | 160 |
| validation | P3M_500_NP | 70 through 89 | 20 |
| evaluation | P3M_500_NP | 30 through 69 | 40 |

Follow the [HD benchmark setup](README.md) for Playwright, `XL_WEIGHTS`, `TEST_CAMERA` and the fixture manifest. Run from the meet folder. The runner defaults to the nine parameter sets under `students/`. Set `DISTILL_ROOT` only to use your own local training directory. Keep all imagery, caches and sample files outside the website.

```powershell
$env:FIXTURES_ROOT = 'C:/local/p3m/evaluation'
$env:SUITE = 'mask'
$env:OUTPUT = 'bitmap'
$env:CASES = 'detailed,tuned672,detailXL,xl960,small672,supervised672,tuned,small640,xl'
npm run --silent bench:hd

$env:SUITE = 'call'
$env:DURATION_MS = '7800'
$env:CASES = 'detailed,small672,tuned672,xl960,detailXL'
npm run --silent bench:hd
```

For motion, use the original development fixtures containing rows 6, 7 and 9, and set `SUITE` to `motion`. For training, prepare the three directories above with one manifest each. Only training and validation are read by the fit scripts. The original run used CPU PyTorch and Python 3.12.

```powershell
$env:DISTILL_ROOT = 'C:/local/p3m'
$env:FEATURES = '0'
node benchmarks/hd/teach.mjs
$env:FEATURES = '1'
node benchmarks/hd/teach.mjs
uv run --no-project --python 3.12 --with torch --with numpy --with pillow python benchmarks/hd/fusion.py
uv run --no-project --python 3.12 --with torch --with numpy --with pillow python benchmarks/hd/student.py
uv run --no-project --python 3.12 --with torch --with numpy --with pillow python benchmarks/hd/student.py --gated --steps 2250 --teacher .25 --output cnn2.json
uv run --no-project --python 3.12 --with torch --with numpy --with pillow python benchmarks/hd/tune.py --ablate
uv run --no-project --python 3.12 --with torch --with numpy --with pillow python benchmarks/hd/tune.py --conservative --ablate --threads 3
```
