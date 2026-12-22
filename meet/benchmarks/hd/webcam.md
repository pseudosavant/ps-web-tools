# Webcam recordings and independent spot checks

The [Microsoft Video Conferencing Dataset](https://github.com/microsoft/VCD) contains ordinary webcam recordings in real rooms. This study uses the unaltered talking-head category of the original VCD release. The recordings include headsets, glasses, hand gestures, varying exposure and busy backgrounds. None came from Room to Meet users or a personal camera.

## Inputs

We screened the first 16 clips for visible accessories and movement. The [extractor](webcam.py) pins the 14 selected source identifiers. The numbering below uses one-based positions in the [VCD MP4 list](https://github.com/microsoft/VCD/blob/main/download/mp4_list.txt) at the time of extraction. Training, validation and testing use separate clips. We did not verify identity across the source collection.

| Split | Clip numbers | Frames available | Image size |
| --- | --- | ---: | --- |
| Training | 1, 2, 3, 4, 5, 7, 8, 11 | 128 | 640 × 384 |
| Validation | 9, 10 | 32 | 640 × 384 |
| Test | 6, 12, 13, 14 | 64 | 1920 × 1080 |

Every window covers source frames 82 through 97, counting from zero. Test images preserve the dimensions of the source MP4. For training and validation the full image is resampled directly to the mask grid. No test clip contributed training frames. The [CDLA Permissive 2.0 license](https://github.com/microsoft/VCD/blob/main/LICENSE-DATA) applies to the dataset.

The performance loop uses all 300 frames of clip 6. It shows a headset wearer moving both hands near their head. FFmpeg decodes the 1920 × 1080 stream as 8-bit YUV 4:2:0 at 30 fps with no additional scaling. The source collection uses WebRTC capture. Microsoft notes that compression or frame interpolation can occur before distribution. We can measure throughput at this resolution without assuming all frames are unique sensor exposures.

## How to interpret the scores

VCD does not supply reference opacity. We used the [Robust Video Matting](https://github.com/PeterL1n/RobustVideoMatting) MobileNetV3 FP32 ONNX model from [release 1.0.0](https://github.com/PeterL1n/RobustVideoMatting/releases/tag/v1.0.0) offline. Its recurrent state starts fresh for each clip, processes six earlier frames and then continues through the measured frames. The [downsampling ratio](https://github.com/PeterL1n/RobustVideoMatting/blob/master/documentation/inference.md) was 0.75 for the smaller inputs and 0.25 for 1080p. The predicted opacity is rounded to 8 bits. The app never loads this model.

Full-frame comparisons on these clips measure agreement with RVM. Training used RVM predictions on other clips, which can favor models that learn its preferences. RVM itself can give dark headset parts and moving fingers too little opacity. Keep these numbers separate from measurements against annotated mattes.

We added [sparse visual checks](webcam-probes.js) to test specific foreground and background decisions independently of the predicted opacity. An AI assistant inspected frames 0, 3 and 7 of all four windows and marked 12 expected foreground and 12 expected background points per frame. It reviewed their locations on the source images. Wearable items count as foreground. Positions cover hands, hair, headsets, glasses, the brim of a cap, visible gaps and room details. The points sample opaque regions and avoid deliberately tracing translucent boundaries.

The score averages absolute opacity error across 288 patches, each 4 × 4 pixels, with equal weight for foreground and background. Neighboring pixels and repeated positions across frames are correlated. This measures specific failures at chosen points. It is too sparse for claims about fine hair quality or general accuracy. RVM output for two clips was inspected before placing the points. No candidate model scores were used to set their positions.

| Test clip | Scene | RVM error at marked points |
| --- | --- | ---: |
| 6 | Hands moving near headphones | 5.493 |
| 12 | Dark headset and glasses | 16.326 |
| 13 | Hat and hanging clothes | 0.000 |
| 14 | Backlit speaker lowering a hand | 0.000 |
| Mean | 4,608 pixels | 5.455 |

Values are percentage points of opacity. A zero means the selected patches agreed exactly with the visual classification, even if other regions had errors.

## Reproduction

Run from the meet directory with FFmpeg available and a separate Python environment. This run used Python 3.13, ONNX Runtime 1.32.0 on CPU, NumPy 2.5.5 and Pillow 13.0.0. Keep the working directory for media outside the served project. The download flag retrieves missing clips and RVM weights. The full uncompressed playback loop requires about 933 MB.

~~~powershell
$root = 'C:/local/meeting-study/data'
python -B benchmarks/hd/webcam.py $root --download
python -B benchmarks/hd/webcam.py $root --test
ffmpeg -nostdin -v error -threads 2 -i "$root/6.mp4" -an -pix_fmt yuv420p -f yuv4mpegpipe "$root/meeting.y4m"
$env:FIXTURES_ROOT = "$root/hd"
$env:TEST_CAMERA = "$root/meeting.y4m"
node --test benchmarks/hd/webcam-probes.test.mjs
~~~

The training and validation manifest is in the frames subdirectory. The test manifest is in hd. Source rows equal 200000 plus 1000 times the clip number plus the frame offset. Test scenes 1 to 4 correspond to clips 6, 12, 13 and 14, in that order. Preserve scene numbering when selecting subsets for the point checks.
