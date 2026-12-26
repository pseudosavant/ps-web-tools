# Local transcription work and recording recovery

I compared the new code with [0.17.0](https://github.com/pseudosavant/ps-web-tools/commit/13972bf) on one Windows laptop. The tests used generated tones, artificial captions and simulated service responses. They needed no provider credentials. They measure local preparation, scheduling and error handling. They cannot establish real recognition accuracy, cost or provider speed.

## Preparation during uploads

The first request still has to succeed by itself. Once it does, the decoder can prepare one additional WAV while waiting for an upload slot. The queue checks for cancellation or a failure before sending it. The default remains three concurrent OpenAI requests and one OpenRouter request. Browsers with native Base64 conversion can skip building an intermediate binary string for OpenRouter.

Each browser processed five copies of a two-minute mono Opus file with alternating tone and silence. The app produced 25 WAVs. Each mock response waited 120 ms after the adapter had built its request. I alternated versions over four timed runs per version. A separate pass verified that the adapters received identical WAV bytes and that speaker labels, timestamps and test text matched. The table shows medians. Adapter time covers request preparation after WAV creation and ends on entry to the fetch stub.

| Browser and request type | Entire queue in 0.17.0 | Updated | Adapter work in 0.17.0 | Updated |
| --- | ---: | ---: | ---: | ---: |
| Edge 159, OpenAI | 2,571 ms | 2,290 ms | 1.5 ms | 1.5 ms |
| Chrome 159, OpenAI | 1,990 ms | 2,148 ms | 2 ms | 2 ms |
| Edge 159, OpenRouter | 5,556 ms | 3,830 ms | 803 ms | 96 ms |
| Chrome 159, OpenRouter | 4,967 ms | 4,231 ms | 638 ms | 103 ms |

The OpenRouter improvement was consistent. The OpenAI results varied across browsers and overlapped between versions. Other work on the same machine can change the timing. An earlier busy Edge run also favored the old queue for OpenAI. There is no reliable evidence here of a general OpenAI speedup.

To isolate scheduling, I also used a virtual clock. The test runs the real queue on 70 artificial clips, replaying the [earlier observed service times](recording.md#live-test) with a fixed amount of simulated preparation per clip. At zero preparation time the two versions finish together. At 20 ms of preparation per clip, the three-request queue finishes in 12,746 ms instead of 13,208 ms. At 80 ms it finishes in 13,212 ms instead of 15,098 ms. These simulations show what can overlap when the browser has work ready.

## Clip boundaries and overlapping speech

A short pause near the end of a long turn could let a clip run beyond the 25-second limit. The new splitter keeps that limit and centers the cut in a quiet interval when possible. If a whole second is within 100 ms of the middle and leaves at least 120 ms of quiet on both sides, it can save a rounded second. The gate for quiet voices is unchanged.

I ran 189 synthetic 30-second turns at low amplitude with one pause of 200 to 980 ms near the limit. The tests kept every input sample in the two adjacent intervals. Median margin measures the shorter distance from the cut to either side of the pause. Request seconds are rounded up per clip.

| Metric | 0.17.0 | Updated |
| --- | ---: | ---: |
| Clips exceeding 25 seconds | 12 | 0 |
| Longest clip | 25,640 ms | 25,000 ms |
| Cuts outside the pause | 2 | 0 |
| Median quiet margin | 60 ms | 280 ms |
| Total rounded seconds | 5,856 | 5,814 |

For the text warning I split a 22-character phrase into two consecutive captions on each of two microphones. I tested all 441 pairs of split positions. A second set changed the last character on one microphone. The previous check missed all 441 split phrases. The updated check found all 441 and neither flagged any of the 441 controls. A separate scan of 10,000 synthetic cues took 46 to 24 ms in Edge and 42 to 17 ms in Chrome, comparing medians of five warm passes. Legitimate repeated speech can still trigger the warning. The app preserves both speakers and never deletes audio based on a text match.

## Failure and recovery checks

- In a 1,500-clip timer run with 17 simulated provider failures and 30 canceled requests, 27 explicit resumes completed the transcript. Every successful clip appeared once.
- In a temporary Edge profile I interrupted both WebM/Opus and MP4/AAC recording. Each run covered an audio suspension, a simulated page freeze, a replaced microphone and a closed storage connection. The two reported gaps survived export and recovery. Both restored ZIPs matched the original bytes. All three decoded endpoints were within 75 ms of the recorded duration. The remote source stayed silent without a renewed recording notice while the local source continued.
- The browser test cancels deletion once, then confirms it while a mock upload is pending. The request stops before the first storage write. The test forces that deletion to fail and verifies a manual retry of transcription with the original microphone selection. A second check races the stop button against an empty final response. Resume finishes the local work without repeating the request.
- The unit suite covers stalled browser reads, native decoding that never settles, storage quota failures and delayed requests. An eight-person recording test verifies one roster snapshot per notice reply and checks all seven remote microphone leases.

## Repeat locally

Use the existing Playwright installation and an available FFmpeg executable. Set `PLAYWRIGHT_PATH` and `CHROME_PATH` if needed. The generated test data stays local.

```powershell
$env:TRANSCRIPT_CONTROL = '13972bf'
$env:RUNS = '4'
node benchmarks/transcript-upload.mjs
npm run test:inputs
$env:BENCH_SPEED = '1000'
$env:BENCH_CLIPS = '1500'
npm run bench:parallel
```

Set `RUNS` to zero to skip timed uploads while keeping the correctness and scheduling checks. For the interruption test, point `RECORDING_SAMPLE` at a generated five-second 580 Hz tone and run `npm run bench:interruption`. Repeat with `RECORDING_CONTAINER` set to `mp4`.
