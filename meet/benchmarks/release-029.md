# Room to Meet 0.29.0

## Transcript and summary

Both provider adapters now request GPT-6 Luna with low reasoning. [Model comparison](luna.md) covers the selection. The speech recognizers are unchanged. Room to Meet sends the summary model continuous speaker turns with their start times. Speakers, microphone labels and transcript text are treated as data.

In one request, Luna identifies paragraph openings in the original language and writes the summary in the selected app language. The browser checks each suggested opening for an exact, unique match in reading order. It keeps the existing words, microphone assignments and recording gaps. Paragraph times use the original anchors or interpolation inside a cue. Supporting quotes can narrow a summary citation to a later cue in a long turn.

The prompt asks Luna to require a commitment or assignment before listing an action. It asks the model to check the whole conversation for unresolved questions and distinguish tentative ideas from decisions. Review generated notes before sharing them.

Without a summary, the browser can group sentences into paragraphs locally. This also works after a failed first summary. If regeneration fails, the existing summary and paragraph layout remain available. Regeneration sends text only. The meeting ZIP saves paragraph locations alongside the editable transcript.

## Clip joins

The 25-second cap applies to temporary transcription uploads. The original local recording is continuous. For sustained speech, the browser examines the final six seconds for a quiet interval. It estimates background noise and prefers a sustained pause to a brief dip in volume. When no clear pause exists it uses the quietest 120 ms. The two uploads meet at the same sample. No audio is cut out or duplicated at that join.

In the [acoustic benchmark](clip-boundaries.md), 58 of 2,680 simulated cuts landed within 120 ms of a clean speech frame at or above −40 dBFS. Previously 424 did. The number of uploads on the 20 complete test inputs stayed at 64. Very soft speech under heavy noise remains difficult. There is no guarantee a clip ends between words or sentences.

## Live OpenAI check

The [speech and layout check](check-speech-layout.mjs) used four one-minute synthetic voices with seeded background noise. Each recording went through the app's actual clip selection, upload, summary and layout code. The comparison used the [reference transcripts](paragraph-speech.json) from clean, unsplit recordings. Each join check compared the ten normalized characters before and after the seam to the reference. Topic checks compared the first eight normalized characters of each new paragraph with the expected opening.

| Language | Clip lengths in seconds | Joins matched | New topic openings matched |
| --- | --- | ---: | ---: |
| English | 23.66, 23.88, 12.46 | 2/2 | 4/4 |
| Spanish | 23.70, 24.00, 12.30 | 2/2 | 4/4 |
| Mandarin | 23.74, 24.00, 12.26 | 2/2 | 4/4 |
| Hindi | 23.74, 24.00, 12.26 | 2/2 | 4/4 |

All four complete normalized transcripts matched the clean references on this run. An earlier tuning run differed elsewhere in Hindi. These generated examples contain clear topic changes. Real conversations may have less predictable pauses, overlap and background noise. OpenRouter was tested with simulated responses only.

Generate the four WAVs locally using the [audio fixture instructions](paragraph-audio.md) through the `--make` step. From the repository root, run `node meet/benchmarks/check-speech-layout.mjs <fixture-directory>` to inspect clip lengths offline. Adding `--live` with `RTM_KEY_FILE` set to a separate OpenAI test key file makes paid requests for the generated recordings and summaries.

## Release checks

- All 833 unit tests passed.
- The [browser check](check-recording-library.mjs) exercised three clips in a single 55-second turn, timestamp seeking, search, clipboard output, edits, regeneration, and retention after a failed replacement. Chrome and Edge passed 36 viewport and language cases each.
- The [multilingual layout tests](../tests/transcript-layout.test.mjs) cover ten languages, punctuation removal, overlaps, ambiguous phrases and reconstruction. [Archive tests](../tests/meeting-archive.test.mjs) check edits and saved paragraph positions. The browser archive check reopened 10,000 cues and retried a failed summary without re-uploading audio.
- The [portable file](portable.md) is 17,075,170 bytes, or 11,797,560 bytes compressed with gzip level 6. The offline rebuild matched the checksum. A three-person portable browser call passed with simulated discovery. The hosted update test loaded the new version on one navigation with the previous tab still open.
