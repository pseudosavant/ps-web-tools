# Clearing the background after movement

The strongest exit penalty removed more of a departing silhouette. It also cut into arriving foreground. A penalty for retaining opaque regions during color changes recovered most of that loss on labeled clips. It did less for webcam footage. **Keep these weights in the lab.** The losses still trade trails against flicker and lost detail. The [training data](real-motion.md#data-and-separation) also carry noncommercial restrictions.

## What changed

We continued training the [609-parameter temporal correction](temporal18.md) for 450 Adam updates with 1,536 paired locations per batch. The learning rate declined from 0.001 to 0.0001. All 11 runs used the same training order, seed, geometry and shader inputs. Each retained its final checkpoint. Replaying the exported coefficients reproduced the validation rows exactly.

* **Exit** penalizes opacity left behind when the label falls by at least 64 of 255. **Clear** also penalizes excess opacity on the next frame if both frames are background, at most 5 of 255.
* **Cover** adds a cost for losing opaque foreground when the color changes in a clip with multiple people. Labels must stay at least 250 of 255 and the weighted temporal color-change feature must reach 0.9. This is a proxy for occlusion. Combined masks cannot tell who crossed in front of whom.
* **Mix** adds penalties for stable residual variation, missing new foreground and regressions relative to the frozen time-edge network. The [trainer](temporal19.py) also tests stronger penalties, squared losses and a time-base initialization.

## Sampled validation

Lower is better in opacity points out of 100. Fast, entry, trail and stable use the [previous definitions](staged18.md). Clear measures excess opacity on the second exposed frame. Cover measures missing opacity on the changing foreground above. Seven eighths of the sampled locations favor difficult cases. These numbers cannot be compared directly to whole-image browser scores.

| Model | Fast | Entry | Trail | Clear | Cover | Stable | Webcam trail | Webcam entry | Webcam stable |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| time-edge | 17.25 | 12.83 | 13.02 | 8.40 | 16.25 | 6.42 | 7.62 | 6.74 | 2.05 |
| time-base | 17.58 | 12.73 | 13.14 | 7.66 | 15.10 | 6.43 | 7.83 | 6.76 | 1.59 |
| more19, unchanged loss | 17.19 | 12.82 | 12.94 | 8.41 | 16.32 | 6.43 | 7.43 | 6.90 | 2.05 |
| exit19 | 17.09 | 13.03 | 12.27 | 8.18 | 16.89 | 6.51 | 6.77 | 7.07 | 2.06 |
| clear19 | 17.08 | 13.15 | 12.05 | 7.91 | 17.03 | 6.55 | 6.55 | 7.23 | 2.04 |
| cover19 | 17.09 | 12.78 | 12.40 | 8.00 | 16.35 | 6.52 | 6.79 | 7.00 | 1.99 |
| mix19 | 17.37 | 12.79 | 13.04 | 8.26 | 15.69 | 6.32 | 7.64 | 6.99 | 1.91 |

The [complete results](measurements/temporal19.csv) cover six labeled clips, two webcams with estimated labels and 20 stills. The labeled clips contain 889 sampled second-frame exposures and 2,452 foreground color changes meeting the above criteria. Neighboring points are correlated. The four final variants followed review of the first seven. No new test clips entered training or selection.

We chose **clear19** for the lowest trail error, **cover19** for its balance between entry and exit, and **mix19** for lower flicker. For a stronger test, collect individual foreground mattes and train directly on places where the front subject changes but the background stays hidden. Compare the same loss on labeled reveals at the actual XL grid.

## Reproduction

From `meet`, use the [temporal training setup](temporal18.md#reproduction) and [browser setup](STUDY18.md#reproducing-the-results). Keep `HD` outside the website. The CPU trainer uses the existing private training and validation caches. The [browser wrapper](replay19.py) reuses the previous evaluation clips and pins the same rendering code. Each browser command runs separately because the plain and staged paths use different compositors. The HD variant is available with `--hd-model`.

~~~powershell
python -B benchmarks/hd/temporal19.py $env:HD
$env:LAB = "$env:HD/round19"
python -B benchmarks/hd/replay19.py --plain hard holdout
python -B benchmarks/hd/replay19.py hard holdout
python -B benchmarks/hd/results18.py edge19Plainhard edge19Plainholdout edge19XLhard edge19XLholdout
~~~
