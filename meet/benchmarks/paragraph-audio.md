# Can the transcription prompt supply paragraph breaks?

The OpenAI transcription service returned a single line in all 23 responses, including seven follow-up requests. It did this even with an explicit paragraph request in the language of the speaker, five distinct topics and a minute of audio. These are raw `gpt-transcribe` results, before Room to Meet collapses whitespace. Preserving provider line breaks in this sample would have added no paragraphs.

## Paired test

The [fixture generator](paragraph-audio.py) reads five short meeting updates in English, Spanish, Mandarin and Hindi. Each update occupies a 12-second slot, with about half a second of silence at the end. The subjects are trains, gardening, the budget, the kitchen and a book selection. The 24-second input uses the first two topics. The 60-second input uses all five.

Each 16 kHz mono WAV went to the [file transcription endpoint](https://developers.openai.com/api/docs/guides/speech-to-text) twice. One request used the [0.28.0 prompt](https://github.com/pseudosavant/ps-web-tools/blob/c58077f/meet/ai-services.js). The other appended this instruction.

> Use a blank line between paragraphs when the speaker moves to a new topic. Keep sentences on the same topic together. Do not add headings or rewrite anything.

The order alternated across languages and clip lengths. The app normally limits clips to about 25 seconds. The minute-long clips test whether additional context alone could help. These were direct API calls from Python with no language or spelling hints.

| Length | Prompt | Nonempty replies | Replies with a line break | Median response time |
| --- | --- | ---: | ---: | ---: |
| 24 s | App | 4/4 | 0/4 | 1.04 s |
| 24 s | App plus hint | 4/4 | 0/4 | 0.95 s |
| 60 s | App | 4/4 | 0/4 | 2.29 s |
| 60 s | App plus hint | 4/4 | 0/4 | 1.82 s |

Each prompt had 20 opportunities to mark a topic change across its eight clips. Neither marked any. Seven of eight pairs had identical text after case folding, Unicode NFC normalization and removing spaces and punctuation. One Hindi rendering of the word for oven differed. The API reported 672 audio seconds, an estimated $0.0504 at the [tested rate](https://developers.openai.com/api/docs/models/gpt-transcribe) of $0.0045 per minute.

## Prompt language and omission

[OpenAI recommends matching the prompt language to the audio](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create). For the same minute-long WAVs, we omitted the prompt field entirely in all four languages. We also translated both the app prompt and paragraph instruction into Spanish, Mandarin and Hindi. The original English result already matched the spoken language, so we reused it in the second row.

| Length | Prompt | Nonempty replies | Replies with a line break | Median response time |
| --- | --- | ---: | ---: | ---: |
| 60 s | None | 4/4 | 0/4 | 1.67 s |
| 60 s | App plus hint in spoken language | 4/4 | 0/4 | 1.93 s |

Neither condition marked any of the 16 topic changes. The seven new requests added 420 seconds of audio and an estimated $0.0315. The total across both tests was 1,092 seconds and an estimated $0.0819.

The recordings were synthetic, each with one speaker. Short and long inputs overlap. There was only one response per condition. This tests whether the app can rely on an explicit formatting request. It does not rank speech recognition models, establish a latency improvement or measure real-world multilingual accuracy.

## Reproduce

Use a fresh temporary folder outside the repository. The following PowerShell commands require uv, Python and FFmpeg. They download Piper voice models into that folder and render the speech locally. No meeting recording is needed.

```powershell
$lab = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
uv run --no-project --with piper-tts==1.9.3 python -m piper_tts.download_voices --download-dir $lab.FullName en_US-lessac-low es_ES-carlfm-medium zh_CN-huayan-medium hi_IN-rohan-medium
uv run --no-project --with piper-tts==1.9.3 --with pypinyin --with unicode-rbnf python meet/benchmarks/paragraph-audio.py $lab.FullName --make
```

The next command sends 11.2 minutes of generated audio to OpenAI and incurs API charges. Set `$testKeyFile` to the path of a separate plain text file holding a test key. The script uses the standard library for the upload. It checks the generated file hashes and stops on any failed request. There is no automatic retry.

```powershell
python -I -S meet/benchmarks/paragraph-audio.py $lab.FullName --send $testKeyFile
```

The optional follow-up sends another seven minutes of the same generated audio. It writes a separate `sensitivity.jsonl` file.

```powershell
python -I -S meet/benchmarks/paragraph-audio.py $lab.FullName --sensitivity $testKeyFile
```

The report reads the local results without contacting a provider. If the follow-up file is present, it verifies that each audio hash matches the original test.

```powershell
python -I -S meet/benchmarks/paragraph-audio.py $lab.FullName --report
```
