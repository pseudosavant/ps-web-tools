# Room to Meet 0.30.0

## What changed

On a long turn, Room to Meet sends **up to 12 seconds first, then up to 60 seconds**. It applies this rule independently to each microphone so changing the selected microphones preserves the estimates for the others. OpenAI uploads still wait for one successful response before running up to three requests at once. The OpenRouter path remains serial.

Silence can end either clip early. Near a limit, the browser searches the last six seconds for a sustained pause. If none is clear, it cuts at a quiet spot. Speech can still cross a cut. The app adds no overlap and discards no samples at these internal cuts. A full 60-second request carries 1,920,044 WAV bytes. A failed request can now cost more to repeat.

**Timing** uses the energy readings already available when cutting the audio. For a cached scan the app collects them while writing the WAV. The browser compares punctuation with quiet sections and finds an ordered sequence of matches. It can skip a punctuation mark or pause. It accounts for changing speech rate and keeps a little quiet audio before the next phrase. It prefers usable provider timestamps and falls back to length estimates when timing evidence is weak. Neither the 20 ms readings nor the timing calculations need another request. The original recording, paragraph choices and recognized words stay separate from these estimates.

**Stop recording** now uses a solid white square. Chrome checks its computed fill in both color schemes.

## How accurate are the timestamps?

These comparisons replay the **same recognition responses** with and without the new timing code. Each figure is absolute error in milliseconds, shown as median / 95th percentile. Lower is better. The first three rows isolate the effect with the same 60-second cap throughout. The last three show the shipping schedule.

| Recording | Cap in seconds | Matched starts | Text alone | With pauses | Within 250 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Read speech | 60 | 164 | 1,229 / 2,873 | 90 / 360 | 136 |
| Held-out reading | 60 | 29 | 336 / 1,280 | 90 / 310 | 26 |
| Synthetic update | 60 | 320 | 328 / 995 | 85 / 168 | 316 |
| Read speech | 12 then 60 | 164 | 1,310 / 3,270 | 90 / 360 | 136 |
| Held-out reading | 12 then 60 | 30 | 277 / 590 | 80 / 340 | 26 |
| Synthetic update | 12 then 60 | 320 | 408 / 944 | 86 / 162 | 320 |

For comparison, 0.29.0 used the 25-second cap and text-based cue timing. Median errors were 277, 281 and 222 ms respectively. The [earlier study](clip-lengths.md) used a coarser estimate based on each whole clip. That explains why its read-speech figure was 1.30 seconds rather than 1.229 seconds with the 60-second cap.

### What reaches the user

The table below uses the shipping schedule. It measures actual SRT row starts after parsing the rendered download and actual paragraph starts from the local layout. Only rows beginning on a matched reference opening are scored. Subtitle grouping can change with timing. The columns show median / 95th percentile in milliseconds.

| Recording | SRT before | SRT after | Paragraphs before | Paragraphs after |
| --- | ---: | ---: | ---: | ---: |
| Read speech | 1,068 / 3,270 | 70 / 360 | 642 / 3,242 | 90 / 460 |
| Held-out reading | 298 / 555 | 100 / 340 | 340 / 445 | 80 / 340 |
| Synthetic update | 404 / 965 | 81 / 168 | 573 / 965 | 90 / 168 |

The read-speech comparison had 92 matched subtitle starts and 60 paragraph starts on each side. The held-out run had 15 and 9. The synthetic run had 204 then 212 subtitle starts and 108 paragraph starts. Across all 36 transcriptions the text sent to the summary model remained identical when local timing was toggled. The app still displays whole seconds on summary links.

## Live upload experiment

Tested December 29, 2026. Four runs per schedule on each main fixture, with balanced order, and one run per schedule on the held-out fixture. Time starts with the same decoded audio. It includes cutting, WAV generation, upload, recognition and response handling. It excludes browser decoding, initial estimates and summary generation. The timing algorithm was tuned separately by replaying the saved responses locally. Elapsed times are medians. Cost is per complete transcription using the app's [gpt-transcribe rate](https://developers.openai.com/api/docs/models/gpt-transcribe) of $0.0045 per minute and reported usage.

| Recording | Cap in seconds | Requests | First reply | Finish | Word error rate | Billed seconds | Cost |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Read speech | 25 | 14 | 1.28 s | 6.41 s | 2.96% | 313 | $0.02348 |
| Read speech | 60 | 6 | 2.22 s | 6.40 s | 2.72% | 310 | $0.02325 |
| Read speech | 25 then 60 | 7 | 1.01 s | 5.29 s | 3.34% | 310 | $0.02325 |
| Read speech | 12 then 60 | 7 | 0.53 s | 4.87 s | 3.47% | 310 | $0.02325 |
| Held-out reading | 25 | 8 | 1.38 s | 3.98 s | 1.92% | 170 | $0.01275 |
| Held-out reading | 60 | 3 | 1.58 s | 3.98 s | 2.40% | 169 | $0.01268 |
| Held-out reading | 25 then 60 | 4 | 0.87 s | 3.32 s | 2.16% | 169 | $0.01268 |
| Held-out reading | 12 then 60 | 4 | 0.58 s | 3.05 s | 1.92% | 170 | $0.01275 |
| Synthetic update | 25 | 21 | 1.04 s | 7.72 s | 0.41% | 459 | $0.03443 |
| Synthetic update | 60 | 8 | 1.76 s | 7.16 s | 0.09% | 452 | $0.03390 |
| Synthetic update | 25 then 60 | 9 | 1.03 s | 7.17 s | 0.00% | 453 | $0.03398 |
| Synthetic update | 12 then 60 | 9 | 0.74 s | 6.65 s | 0.00% | 453 | $0.03398 |

The 12-second opening cap gave the quickest first response and finish on all three fixtures. It did **not** consistently improve recognition. In the 734-word reading it averaged 25.5 word edits versus 20 with a uniform 60-second cap and 21.75 with the old cap. On the held-out 416 words it had eight edits, equal to the old cap. On the synthetic update it had none. Cost changed very little. The 343 uploads reported 12,918 billed seconds, approximately $0.97 in total.

### Limits and stress tests

- The 306.80-second reading contains 43 public [LibriSpeech](https://www.openslr.org/12/) utterances. The 166.99-second check uses the other 30 distinct utterances from the same reader. The 447.82-second synthetic update contains 80 sentences and 1,167 reference words. Repeated runs reuse the same audio. These are single-speaker examples with constructed pauses. They do not measure accuracy on spontaneous conversation, overlapping speakers or other readers.
- Timing scores compare the first correctly aligned word of each reference utterance with its known start. Inside a cue the scorer interpolates by character position. The reference may include a breath or quiet lead-in. The figures measure agreement with reference boundaries, not exact word onset. The subtitle and paragraph tests only use actual row starts.
- The shipping schedule took 0.40, 0.49 and 0.45 ms per clip at the median for local cue generation on the reading, held-out reading and synthetic update respectively. All three 95th percentiles were below 1 ms. These warm Node timings exclude recognition and decoding.
- With seeded white noise added only to the timing input at 5 dB signal-to-noise ratio, median errors were 60, 70 and 115 ms. At 0 dB the results reverted to text-only timing. This isolates the estimator. It says nothing about what the recognizer would hear in that noise.
- An offline 60-second check used five topics each in English, Spanish, Mandarin and Hindi. Supplied text and opening phrases held recognition constant. The 16 later paragraphs began 110 to 440 ms before the scheduled topic starts, inside the artificial gaps. All four texts survived unchanged. This checks punctuation and timing across scripts, not live recognition quality in those languages.
- Rotating short turns across three synthetic microphones gave identical audio and 80 requests for all four schedules. A five-microphone browser test with repeated 19-second turns needed 30 requests instead of 25 because each microphone's first turn split once. Both mocked provider paths delivered identical concatenated PCM. All 378 artificial pause tests stayed inside the pause and under the cap.
- Chrome checks cover the recording library, SRT and recap controls, recording and stopping, microphone selection, partial archive recovery, a 0.29.0 upgrade and the portable build.

## Reproduce

[Aggregate results](clip-timing-results.jsonl) include run timings, edits, join scores, matched counts, noise tests and local processing time. No audio, credentials or transcript text is included.

Use the [fixture setup](clip-lengths.md#protocol-and-limitations) to prepare the two main folders. From the repository root, create a fresh third folder for the remaining utterances. The commands with `--live` use a paid test key in `RTM_KEY_FILE`. Use only the generated test audio and keep the logs outside the repository.

```powershell
$holdout = Join-Path $lab.FullName holdout
uv run meet/benchmarks/clip-human.py $holdout --holdout-from $human
node meet/benchmarks/clip-lengths.mjs $human --order=25,60,12+60,25+60 --passes=4 --live --out="$human/pilot30.jsonl"
node meet/benchmarks/clip-lengths.mjs $speech --order=25+60,12+60,60,25 --passes=4 --live --out="$speech/pilot30.jsonl"
node meet/benchmarks/clip-lengths.mjs $holdout --order=25,60,12+60,25+60 --live --out="$holdout/pilot30.jsonl"
foreach ($folder in @($human, $speech, $holdout)) {
    node meet/benchmarks/clip-score.mjs $folder "$folder/pilot30.jsonl"
    node meet/benchmarks/clip-timing.mjs $folder "$folder/pilot30.jsonl"
    node meet/benchmarks/clip-lengths.mjs $folder --order=25,60,12+60,25+60 --turns
}
```

The multilingual check runs offline with `node meet/benchmarks/check-speech-layout.mjs PATH` on the [generated paragraph fixtures](paragraph-audio.md). From the tool folder, run `npm test` for unit tests and `npm run bench:upload` for the simulated browser uploads.
