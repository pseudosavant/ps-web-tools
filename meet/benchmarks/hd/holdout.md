# Independent motion holdout

Eight different clips provide 480 additional labeled frames at 30 fps. Each contributes frames 30 through 89, the middle two seconds of the source. The selection used subject variety, crop geometry and labels. No model scores guided the choice of scenes or frames.

The first four clips each isolate one person. The script checks that all other alpha layers are empty throughout the crop. The last four are a stress test for multiple people sharing the frame. Their target is the combined opacity of every provided foreground layer. For alpha values between zero and one, this is one minus the product of the layers' transparencies. The script performs 8-bit image arithmetic before resizing. No foreground ID is shared across these clips or with the [eight previous clips](MOVEMENT.md#eight-motion-clips).

| Scene | Test row | Description | Crop pixels | Mean opacity | Rapid change | Edge ratio |
| ---: | ---: | --- | --- | ---: | ---: | ---: |
| 1 | 3 | Person taking a selfie | 448 × 252 | 8.4% | 0.149% | 1.85 |
| 2 | 4 | Headphones and hand gestures | 432 × 243 | 37.5% | 0.492% | 4.10 |
| 3 | 36 | Red hair, glasses and tablet on a busy background | 256 × 144 | 30.0% | 0.098% | 2.77 |
| 4 | 55 | Hard hat and fast arm movement | 736 × 414 | 28.1% | 2.721% | 5.32 |
| 5 | 39 | Two overlapping people with moving arms | 1456 × 819 | 33.8% | 0.769% | 3.53 |
| 6 | 42 | Four layers, selfie stick and dark street | 1472 × 828 | 42.9% | 1.559% | 2.79 |
| 7 | 57 | Three layers, dancing and a hand near the face | 1712 × 963 | 31.3% | 1.389% | 3.12 |
| 8 | 58 | Head turn, hair and phone gestures | 1360 × 765 | 43.6% | 0.306% | 3.55 |

Mean opacity averages the reference mask over the whole frame. Rapid change is the fraction of all pixels with an absolute reference opacity change of at least 64/255 between successive frames. It describes the footage. The browser's fast-motion error uses only the union of consecutive edge bands.

The script checks the timestamps and confirms that the average luminance gradient at label edges peaks at zero frame offset across offsets of ±2 frames. The edge ratio compares the aligned gradient to gradients shifted ten pixels in four directions at 640 × 360. All eight exceed the 1.25 threshold from [the earlier extraction code](prepare-next.py).

## Interpretation

Treat the single-person clips separately from the multi-person stress test. Small crops were enlarged to 1280 × 720. They cannot establish native HD hair detail. The larger scenes include real moving people layered onto unrelated backgrounds. Scale differences, abrupt layer boundaries and occasional people visible in the background video can make the target ambiguous. The labels describe the provided foreground layers only. These clips test unseen source IDs within the same dataset. They do not guarantee generalization to different cameras, people or lighting.

## Reproduction

Use the [VRM-10K test split](https://huggingface.co/datasets/xsourse/VRM-10K) from the [previous study](NEXT.md#sources-and-test-design), revision `f13afb2a856c96694b89b34d49584d834077c6bd`. Lehan Yang and colleagues published [VRMDiff](https://arxiv.org/abs/2503.10678) in 2025. The dataset uses VideoMatte240K foregrounds with Storyblocks footage and DVM backgrounds. The dataset is distributed under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). We used the clips only for local noncommercial evaluation.

From the meet directory, with FFmpeg and ffprobe available, run this command with private paths outside the website.

```powershell
uv run --no-project --with numpy --with pillow --with pyarrow python benchmarks/hd/holdout.py C:/local/test-00000-of-00018.parquet C:/local/holdout
```

Use the output directory as `FIXTURES_ROOT` with `SUITE=video` and the [HD runner](README.md#reproduce). Only the extraction code, methodology and numeric measurements belong in the repository.
