# Room to Meet | Luna reasoning and transcript paragraphs

Tested December 29, 2026 against [Room to Meet 0.28.0](https://github.com/pseudosavant/ps-web-tools/tree/c58077f/meet). This is a benchmark. It does not change the app's model or send any meeting data.

**Recommendation.** Try `gpt-6-luna` at **low** for a combined summary and paragraph layout. High made slightly fewer extra breaks. It took nearly three times as long. Keep `gpt-transcribe` for speech recognition. Ask the summary model to identify paragraph openings directly in the original text. The browser can verify exact matches without choosing likely sentence boundaries or letting the model rewrite the transcript.

## Summaries with the production prompt

The [runner](luna.mjs) captures the app's English summary request with a local stub. The live trial uses the same instructions, structured response schema, 3,500 output token limit and OpenAI Responses API with storage disabled. The baseline is `gpt-5.4-mini` with reasoning disabled. The API returned `gpt-5.4-mini-2026-03-17` and `gpt-6-luna`. Model names below denote requested reasoning effort.

All seven configurations got **48/48** expected facts with exact timestamps on eight [short meeting transcripts](recap-fixtures.json) run twice. Each has one scored decision, action and unresolved question. The inputs include English, Spanish, German, French, Japanese, Mandarin, Arabic and a Portuguese / English conversation. The output language was English throughout.

The longer [stress test](recap-stress.json) is one eight-minute, 63-turn English meeting repeated three times. It includes similar names, corrections, tentative suggestions, competing dates and an instruction embedded in the conversation. There are three reference decisions, four actions and two open questions per run.

| Configuration | Short median | Short cost per 1,000 | Short mean reasoning tokens | Longer facts with exact time | Longer median |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPT-5.4 mini | 1.37 s | $1.225 | 0 | 24/27 | 2.17 s |
| Luna none | 1.45 s | $0.147 | 0 | 24/27 | 2.61 s |
| Luna low | 1.42 s | $0.147 | 0 | 26/27 | 2.39 s |
| Luna medium | 1.92 s | $0.216 | 124 | 24/27 | 4.75 s |
| Luna high | 1.87 s | $0.237 | 152 | 24/27 | 4.37 s |
| Luna xhigh | 2.46 s | $0.267 | 212 | 24/27 | 6.67 s |
| Luna max | 3.90 s | $0.382 | 438 | 0/3 completed | No result |
| Luna max with 16,000 tokens | | | | 24/27 | 41.78 s |

Low reported zero reasoning tokens on both original summary tests. Its modest lead could be run-to-run variation. Max spent all 3,500 tokens on reasoning in each longer trial. With more room it averaged 7,186 reasoning tokens and took 31.92 to 67.51 seconds. It still missed the question about elevator access before 8 a.m.

A separate prompt asked for a final check of the whole timeline for unresolved questions and commitments. On the same longer meeting, none scored 27/27, low 26/27, and mini, medium and high each scored 24/27. This is too small a sample to infer a general ranking for summary accuracy.

The [scorer](luna-score.mjs) checks required and forbidden phrases in the appropriate section, then checks the cited time. This tests reference recall and citation accuracy. It does not measure the quality of the overview, all possible phrasings or unsupported additions. We also reviewed the 46 completed longer summaries, including the combined tests below. All captured the three original decisions and four original tasks. The most frequent omission was the elevator question. Some summaries promoted a suggestion to a commitment.

## Can the model choose the breaks without sentence IDs?

Yes. Each trial gives the model one speaker label and start time, followed by continuous text. No candidate markers, hints about the number of breaks, or sentence segmentation are supplied. The request still asks for the summary. A new structured field called `newParagraphs` contains a list of verbatim opening phrases in the original language, one for each new paragraph after the first. An exact search locates each phrase in the source.

The initial prompt asked for 12 to 28 characters at each change of topic. It often missed subtopics within a single meeting update. Mini found 4/21 intended starts and Luna none found 5/21. The revised prompt requests short reading paragraphs, including shifts to a new task, example or concern. It asks for layout first, removes character counting and permits short substrings in languages without spaces. The trials changed these instructions together.

### Same seven talks across all efforts

| Configuration | Reference starts found | Other proposals | Exact layouts | Median including summary |
| --- | ---: | ---: | ---: | ---: |
| GPT-5.4 mini | 14/21 | 19 | 1/7 | 2.32 s |
| Luna none | 20/21 | 7 | 2/7 | 2.27 s |
| Luna low | 21/21 | 1 | 6/7 | 3.62 s |
| Luna medium | 21/21 | 2 | 5/7 | 4.05 s |
| Luna high | 21/21 | 0 | 7/7 | 10.42 s |
| Luna xhigh, extended | 21/21 | 2 | 5/7 | 10.13 s |
| Luna max, extended | 21/21 | 2 | 5/7 | 46.00 s |

The last two used 16,000 output tokens. With the earlier prompt and the app's 3,500 limit, max ran out of tokens on all 14 original and punctuation-stripped inputs. Xhigh ran out once. We limited the expanded test to the five faster configurations.

### Expanded test with the revised prompt

The 25 cases have 75 editorial reference breaks across ten languages. They include seven [original monologues](paragraph-fixtures.json), the same seven with sentence-ending punctuation removed, seven [fresh passages](paragraph-holdout.json) with two to six paragraphs, and four [transcriptions of synthetic speech](paragraph-speech.json). The written material includes English, Spanish, Japanese, Chinese, Arabic, Hindi, French, Portuguese, German, Thai and an English / Spanish switch. The holdout was introduced after refining the prompt.

| Configuration | Found | Other proposals | Of those, unusable | Exact layouts | Median | Cost for 25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GPT-5.4 mini | 58/75 | 54 | 9 | 6/25 | 2.03 s | $0.05353 |
| Luna none | 73/75 | 22 | 0 | 10/25 | 2.18 s | $0.00510 |
| Luna low | 75/75 | 6 | 0 | 20/25 | 3.58 s | $0.00774 |
| Luna medium | 75/75 | 11 | 0 | 17/25 | 3.78 s | $0.01201 |
| Luna high | 75/75 | 4 | 0 | 22/25 | 10.09 s | $0.01876 |

The scorer compares the start of each exact, unique quote with the authored paragraph starts. It rejects empty, missing, ambiguous, duplicate and turn-initial matches. Exact layouts match the entire set of reference positions with no other proposals. Alternative breaks may be reasonable. The repeated material and synthetic voices limit generalization.

* Without sentence-ending punctuation, low, medium and high each found 21/21. Low proposed three other breaks, medium four and high two.
* On the seven fresh examples high found 17/17 with no extras. Low found 17/17 with two extras.
* On the four one-minute speech transcripts low and none both found 16/16 with no extras. The assembled text in each fixture matches the original transcription exactly.

### Combined meeting

We appended one uninterrupted report to the longer meeting, asked for layout only within long turns and kept the final timeline check. Each configuration ran twice. The last report has three internal breaks. Other turns should not be split.

| Configuration | Correct / proposed breaks | Original facts with exact time | Median |
| --- | ---: | ---: | ---: |
| GPT-5.4 mini | 0/45 | 16/18 | 3.75 s |
| Luna none | 6/109 | 14/18 | 6.12 s |
| Luna low | 6/6 | 14/18 | 4.74 s |
| Luna medium | 6/6 | 14/18 | 10.30 s |
| Luna high | 6/6 | 16/18 | 13.71 s |

None often quoted the beginning of an existing turn. Low and higher efforts consistently isolated the intended long turn. Summary citations sometimes pointed to an earlier suggestion. The new report adds a genuine fifth action that nine of ten summaries captured. The scorer's `extras` field counts entries beyond the original section totals, so it includes valid additions. Low twice described a proposed weighing exercise too strongly. A production trial should explicitly separate proposals and commitments and verify summary quality on longer conversations.

## Why use the text stage?

The [audio test](paragraph-audio.md) got **23 single-line replies out of 23** from OpenAI `gpt-transcribe`, before any whitespace cleanup. It included instructions in the spoken language, no prompt, clips close to the app's 25-second maximum and clips of a full minute. The [file transcription API](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create) offers no dedicated paragraph switch for this model. [OpenAI's guide](https://developers.openai.com/api/docs/guides/speech-to-text) recommends it for recorded audio. We did not compare word accuracy against other recognizers or run the app's OpenRouter path.

For production, keep speaker changes and real pauses as hard boundaries. Permit internal breaks only in eligible long turns. Accept each phrase only if it resolves uniquely and in order. Skip ambiguous matches. Never rewrite the words. Use the existing timing anchors to estimate a new paragraph's time when precise word times are unavailable. Keep the original cues for playback and citations. Retain a readable fallback if the summary fails or a user chooses transcription alone. This requires no additional upload or model request during a normal combined summary.

## Cost and timing

[Aggregate results](luna-results.jsonl) cover 398 metered text requests. There were 380 completions and 18 incomplete responses at the output limit. One additional HTTP 503 on a mini speech fixture was retried separately. The prior availability checks are excluded. The text runs used 431,381 input tokens, including 78,095 cached, and 380,891 output tokens, including 283,910 reasoning tokens.

We estimated cost using the [Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) and [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) rates at test time. Input / output per million tokens were $0.10 / $0.50 and $0.75 / $4.50 respectively. Cached input counts at 10% in these estimates. The text portion was about $0.332, or $0.346 treating all input as uncached. [Audio](https://developers.openai.com/api/docs/models/gpt-transcribe) added $0.082. These estimates exclude possible cache write charges and other billing adjustments. The short-meeting estimates extrapolate the observed 16 requests with their cache hits.

Latency is wall time from request start through receipt of the JSON body for completed English responses. The runner rotates order and reverses it on alternate passes. Two or three workers typically ran in parallel and some suites overlapped. These are observed API times, without the audio stage, browser work or time waiting in the runner's queue. The aggregate file reports milliseconds. Rows prefixed `meeting-breaks/` score the same calls as `meeting/` and omit billing fields.

## Reproduction

Run from the repository root with Node.js 25. The default is an offline dry run. Check out the tested revision to reproduce the production prompt if it changes.

```powershell
node meet/benchmarks/luna.mjs --lane=recap --repeat=2
```

The following commands make paid API requests. Set `RTM_KEY_FILE` to the path of a file containing an OpenAI test key. Use an empty directory outside the repository for the result files. The runner refuses to overwrite existing files. Each JSONL file contains the generated answers for the synthetic inputs.

```powershell
$lab = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
$runner = 'meet/benchmarks/luna.mjs'
$fast = 'mini,none,low,medium,high'
function Invoke-LunaTrial($name, $lane, $passes, $efforts, [switch]$Extended) {
    $options = @('--live', "--lane=$lane", "--repeat=$passes", "--efforts=$efforts", "--output=$($lab.FullName)/$name.jsonl")
    if ($Extended) { $options += '--extended' }
    node $runner @options
    if ($LASTEXITCODE) { throw "Check $name before resuming" }
}
$all = "$fast,xhigh,max"
Invoke-LunaTrial recap recap 2 $all
Invoke-LunaTrial stress stress 3 $all
Invoke-LunaTrial stress-max stress 3 max -Extended
Invoke-LunaTrial checklist checklist 3 $fast
Invoke-LunaTrial paragraph paragraph 1 $all
Invoke-LunaTrial unpunctuated unpunctuated 1 $all
Invoke-LunaTrial reading reading 1 $fast
Invoke-LunaTrial reading-more reading 1 'xhigh,max' -Extended
Invoke-LunaTrial stripped stripped 1 $fast
Invoke-LunaTrial holdout holdout 1 $fast
Invoke-LunaTrial speech speech 1 $fast
Invoke-LunaTrial meeting meeting 2 $fast
```

For an interrupted run pass `--resume=path/to/partial.jsonl` with the same lane, effort list, token limit and repeat count and a fresh output path. Include both files when scoring. The following commands are offline.

```powershell
$files = @(Get-ChildItem $lab.FullName -Filter '*.jsonl' | Select-Object -ExpandProperty FullName)
node meet/benchmarks/luna-score.mjs @files
$pool = @($files | Where-Object { [IO.Path]::GetFileNameWithoutExtension($_) -in @('reading','stripped','speech','speech2','holdout') })
node meet/benchmarks/luna-score.mjs --pool @pool
```

Use `--misses` for local inspection of mismatches. See the [audio protocol](paragraph-audio.md) for the separate audio test.
