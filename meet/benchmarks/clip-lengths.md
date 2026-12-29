# Room to Meet | How long should an audio upload be?

Tested December 29, 2026 with [0.29.0](https://github.com/pseudosavant/ps-web-tools/tree/19958ec/meet) and the live OpenAI API. No meeting data or personal audio was used. This is a benchmark only.

**Recommendation.** Keep 25 seconds for general calls. Test 60 seconds as a candidate for long uninterrupted speech if we improve timestamp alignment. A two-minute cap gave little extra cost savings and increased initial wait and retry size.

## Origin of the cap

The [first implementation](https://github.com/pseudosavant/ps-web-tools/blob/172c3c5/meet/speech-audio.js#L7) already used 25 seconds when [uploads were serial](https://github.com/pseudosavant/ps-web-tools/blob/172c3c5/meet/transcript.js#L74). The [later concurrency test](https://github.com/pseudosavant/ps-web-tools/blob/19958ec/meet/benchmarks/recording.md#live-test) held the clips constant. Neither establishes an optimal duration. [OpenAI's file limit](https://developers.openai.com/api/docs/guides/speech-to-text) is 25 MB. At 16 kHz and 16 bits per mono sample, a 120-second WAV takes 3.84 MB plus a 44-byte header.

The [upload queue](https://github.com/pseudosavant/ps-web-tools/blob/19958ec/meet/transcript.js#L267) waits for one successful response before sending up to three requests at a time. A longer first request delays all the rest. Four clips are enough to occupy three workers after that first response. With three clips, only two workers can run concurrently. The number and length of the final few requests also affect total time.

## Live results

I ran four passes per maximum length per recording. Each cap occupied each position in the order once. The two recordings ran separately. Tables show median elapsed time. Word error rate is the sum of substitutions, insertions and deletions divided by the number of reference words across the four runs. Lower is better. Each row's estimated price is for one complete transcription, based on reported seconds and the [gpt-transcribe rate](https://developers.openai.com/api/docs/models/gpt-transcribe) of $0.0045/minute.

### Human read speech

5 minutes 6.8 seconds, 43 utterances, 734 reference words. All caps sent 306.80 seconds of audio.

| Cap | Requests | First response | Finish | Word errors | Billed seconds | Cost | Median timing error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 25 s | 14 | 1.13 s | 5.88 s | 2.96% | 313 | $0.02348 | 0.26 s |
| 30 s | 12 | 1.44 s | 5.94 s | 3.13% | 311 | $0.02333 | 0.36 s |
| 60 s | 6 | 2.18 s | 5.90 s | 2.79% | 310 | $0.02325 | 1.30 s |
| 120 s | 3 | 3.82 s | 7.04 s | 3.07% | 309 | $0.02318 | 1.54 s |

The 60-second cap averaged 20.5 word edits versus 21.75 with 25 seconds. The difference is small. The 120-second case reached only two simultaneous requests. Both of its repeated join locations included a recognition difference in the surrounding six words. Review identified a compound-word spelling and a proper name. A mismatch near a join does not establish that the cut caused it.

### Synthetic meeting update

7 minutes 27.82 seconds, 80 sentences, 1,167 reference words. All caps sent 447.80 seconds of audio.

| Cap | Requests | First response | Finish | Word errors | Billed seconds | Cost | Median timing error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 25 s | 21 | 1.16 s | 7.57 s | 0.34% | 459 | $0.03443 | 0.22 s |
| 30 s | 17 | 1.27 s | 7.81 s | 0.17% | 456 | $0.03420 | 0.21 s |
| 60 s | 8 | 1.83 s | 7.62 s | 0.09% | 452 | $0.03390 | 0.34 s |
| 120 s | 4 | 3.30 s | 7.88 s | 0.02% | 450 | $0.03375 | 0.57 s |

All four reached three simultaneous requests. Across the four passes the 25-second setting had 3, 3, 5 and 5 edits. The 120-second setting had 0, 0, 0 and 1. All 184 checked join windows across all settings and passes matched the reference exactly. This is a single synthetic voice. A few words can move these percentages.

### Combined transcript and summary

The [recap check](clip-recap.mjs) ran the current Luna Low prompt once on each of the 16 actual synthetic meeting transcripts. It includes summary generation, paragraph matching and local layout. Each total is the sum of a transcription run and its separately timed recap. The median of paired totals can differ from adding the two medians.

| Cap | Median recap | Median combined time | Median combined cost |
| --- | ---: | ---: | ---: |
| 25 s | 6.88 s | 14.74 s | $0.03522 |
| 30 s | 6.34 s | 14.29 s | $0.03495 |
| 60 s | 5.79 s | 13.27 s | $0.03465 |
| 120 s | 5.94 s | 14.15 s | $0.03449 |

Most of the observed difference came from the second request. The app rejoins speech before sending it to Luna. A larger clip does not remove a summary request. The variability across four runs is too large to attribute this difference to the cap.

The full study used 340 transcription uploads and 16 summaries. Estimated charges were $0.918 for audio and $0.012 for text. Text estimates use [Luna rates](https://developers.openai.com/api/docs/models/gpt-6-luna) of $0.10 per million input tokens, $0.01 for cached input and $0.50 for output. They exclude possible cache write charges and billing adjustments. See [transcription measurements](clip-results.jsonl) and [recap timings](clip-recaps.jsonl).

## Where the cap matters

- **Short turns.** A separate offline run distributed the 80 synthetic sentences across three microphone tracks with silence between each person's turns. All caps produced 80 byte-identical requests in the same order and 510 rounded seconds. On the human sample arranged the same way, the caps produced 44, 43, 43 and 43 requests respectively. Quiet stretches already create shorter clips.
- **Long queues.** I replayed eight copies of each measured sequence of request durations with the first request alone and then three available slots. On approximately 60 minutes of synthetic speech the simulated medians were 52.7, 53.7, 46.4 and 44.4 seconds in ascending cap order. The 60-second cap saved about 12% in this simulation. On 41 minutes of read speech the estimates were 38.7, 37.6, 31.1 and 29.2 seconds. These are scheduling estimates only. Reusing service times ignores rate limiting, changes in bandwidth and server load, local work and different final clips.
- **Retries and timing.** A failed two-minute upload can require reprocessing up to 4.8 times as much audio as a failed 25-second upload. The current OpenAI path estimates positions inside each clip from text length. More time between known positions leaves more room for drift when speaking speed varies.

## Protocol and limitations

The [runner](clip-lengths.mjs) substitutes a different maximum in a test-only copy of the app's clip extractor. The pause detector, six-second search for quiet intervals, WAV conversion, adapter, prompt and scheduler are the same throughout. Timing starts from decoded mono samples. It includes clip extraction, upload, API processing, response parsing, cue generation and sorting. It excludes browser-specific decoding, the optional preflight, UI rendering, and the file read. These were Node.js 25.3 trials on one Windows computer and one network. OpenRouter was not tested.

The [scorer](clip-accuracy.mjs) lowercases English words, normalizes apostrophes, separates hyphens, and equates common titles and numerals zero through twenty with their spoken forms. The score can still count spelling conventions, contractions and other formatting as word changes. A clean join means the three words on either side align to six consecutive reference words. Timing error compares the position of each matched opening word, interpolated by Unicode character position inside its clip, to the known sentence or utterance start. This is a proxy for seek accuracy. It includes the small amount of leading silence in each reference segment. Repeated passes capture service variation on the same audio. They are not independent speech samples.

The [read speech fixture](clip-human.py) uses the [LibriSpeech ASR corpus](https://www.openslr.org/12/) by Vassil Panayotov, Guoguo Chen, Daniel Povey and Sanjeev Khudanpur under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), via this [validation subset](https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy). It trims or pads quiet edges to retain about 100 ms of context and concatenates distinct utterances in ID order. The [meeting fixture](clip-speech.py) uses an original workshop update and the Piper en_US-lessac-medium voice. Neither recording simulates competing speech, room echo or packet loss.

## Reproduce

Run these PowerShell commands from the repository root with Node.js, Git, uv and FFmpeg available. The fixture steps fetch public data and a voice model. The first four-way comparisons are offline.

```powershell
$lab = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
$human = Join-Path $lab.FullName human
$speech = (New-Item -ItemType Directory -Path (Join-Path $lab.FullName speech)).FullName
uv run meet/benchmarks/clip-human.py $human
uv run --no-project --with piper-tts==1.9.3 python -m piper_tts.download_voices --download-dir $speech en_US-lessac-medium
uv run --no-project --with piper-tts==1.9.3 python meet/benchmarks/clip-speech.py $speech
foreach ($folder in @($human, $speech)) {
    node meet/benchmarks/clip-lengths.mjs $folder
    node meet/benchmarks/clip-lengths.mjs $folder --turns
}
```

The following steps use paid API calls. Set `RTM_KEY_FILE` to the path of a separate OpenAI test key file. Use only the two generated test folders. The raw JSONL files contain transcript text and must stay outside the repository. Run one batch at a time. The recap step uses the saved synthetic transcripts without uploading audio again.

```powershell
node meet/benchmarks/clip-lengths.mjs $human --live --passes=4 --out="$human/rounds.jsonl"
node meet/benchmarks/clip-lengths.mjs $speech --live --passes=4 --order=120,60,30,25 --out="$speech/rounds.jsonl"
node meet/benchmarks/clip-recap.mjs $speech "$speech/rounds.jsonl" --live --out="$speech/recaps.jsonl"
```

The scoring step reads local results only.

```powershell
foreach ($folder in @($human, $speech)) {
    node meet/benchmarks/clip-score.mjs $folder "$folder/rounds.jsonl"
}
```
