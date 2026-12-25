# Meeting audio and transcription tests

## Conversation and concurrency in 0.15.0

**Keep the microphones separate.** A participant label identifies the source track. It cannot tell two people at the same microphone apart. Echo or loudspeakers can put the same voice on multiple tracks. The app flags similar phrases on nearby turns from different tracks. It preserves both turns. In the transcript, check **Play only the speaker’s mic at each timestamp** to review an attribution. Recap timestamps always play the mix.

### Live test

I used 22 public English turns from ES2011a in the [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/download/) from the AMI Consortium, [CC BY 4.0](https://groups.inf.ed.ac.uk/ami/corpus/license.shtml). The [individual headset utterances](https://huggingface.co/datasets/edinburghcstr/ami) starting at 724.8 to just before 766.6 seconds were placed at the original offsets in a 43.5-second window starting at 724.5 seconds. Each channel was peak-normalized with limited gain and encoded as 32 kb/s mono Opus. The gaps between selected utterances were silent. This is a reconstructed conversation with real turn timing. It is easier than continuously open microphones.

Edge on Windows ran the app's WAV extractor and [OpenAI transcription](https://developers.openai.com/api/docs/models/gpt-transcribe) adapter. Every speed run sent the same 14 verified WAVs. The timer included local decoding and API responses. The first upload always finished on its own before the others started. The run order was 1, 2, 3, 4, 3, 2, 1. Individual times vary with network and service load.

| Maximum in flight | First pass | Return pass | Mean | Speedup over serial mean |
| --- | ---: | ---: | ---: | ---: |
| 1 | 13.29 s | 7.45 s | 10.37 s | 1.00× |
| 2 | 7.21 s | 4.46 s | 5.83 s | 1.78× |
| 3 | 4.33 s | 3.52 s | 3.93 s | 2.64× |
| 4 | 3.52 s | Only one run | 3.52 s | 2.94× |

The return pass alone gave a 2.12× speedup at three. Four had only one observation, essentially tied with the faster three-request run. Three limits exposure to simultaneous charges, cancellation and rate limits. OpenRouter stays serial. These short runs cannot predict throughput on every account or on an hour of speech.

I normalized English words to lowercase alphanumeric tokens, removing apostrophes. I aligned the 181 human reference words to each mic’s transcript by minimum edit distance. An overlap word had its annotated midpoint inside another selected speaker’s turn. A match requires the right word on the right mic in aligned order. Word error rate also counts insertions, deletions and substitutions.

| Condition | Matched in overlap (73) | Matched solo (108) | Insertions | Word error rate |
| --- | ---: | ---: | ---: | ---: |
| Separate headsets, seven passes | 65–66 | 96–97 | 1–2 | 10.5–11.6% |
| Simulated leakage | 62 | 97 | 306 | 181.2% |
| Simulated background conversation | 56 | 93 | 240 | 150.3% |

Each headset track corresponded to one speaker. In the leakage test, each mic also picked up the other voices 24 dB lower with 40–70 ms of delay. The noise test added other speech from the same public meeting at a nominal 12 dB signal-to-noise ratio. Extra words can take error above 100%. In the leakage test, 265 of 477 output tokens belonged to exact four-word sequences from another microphone’s human reference within 4.5 seconds of the relevant cues. No tokens met that test on any clean pass. That comparison detects duplicate phrases. It does not independently identify voices. The repeated-phrase check warned on leakage, stayed quiet on all seven headset passes and missed the unrelated background voices. It cannot verify identity or guarantee clean audio.

With one shared mix, 144 of 181 reference tokens appeared, counting each occurrence at most once and ignoring order and speaker. Separate tracks recovered 162–163 by this looser measure. There is no per-person score for the mix. Sound on a shared mic carries a single label.

For the clean tracks, about 94% of matched word midpoints landed inside the displayed cue. About 98% were inside or within half a second of it. The worst miss was 0.92 seconds. This measures coverage by a subtitle interval. It does not establish word-level precision. One [GPT-5.4 mini recap](https://developers.openai.com/api/docs/models/gpt-5.4-mini) took 1.90 seconds. All seven timestamp references corresponded to actual transcript times. Matching a time does not establish the truth of the statement next to it.

The live test used 119 transcription requests with 894 rounded audio seconds and one summary with 523 input and 226 output tokens. The estimated cost at the tested rates was about $0.069. The test used only public speech. Credentials, audio and returned transcripts are excluded from the repository.

### Why the app keeps quiet overlaps

A local prototype compared the shape of each microphone's short-term volume with louder mics over nearby delays. It marked likely echoes before applying pause detection and padding. For the simulated leakage above, a correlation threshold of 0.85 reduced the candidate audio from 169.6 to 80.8 seconds. It kept all measured speech frames. On a different 97-second excerpt from the same meeting it reduced 355.4 to 150.0 seconds, but kept only 96.3% of the active frames during overlap. With simulated reflections and drift, that fell to 95.2%. Even on the second clean sample, some low-level overlap was lost.

These are offline 10 ms frame measurements against pre-mix audio above −70 dBFS. They measure coverage before speech recognition. The prototype used a simplified gate and no additional cloud requests. The shipped extractor keeps its conservative threshold. A global volume cutoff also lost quiet frames.

### Playback, failure and interruption checks

The full replay used 11,200 logical clips across five microphones per run. Its timers repeated the individual latencies from the faster sequential API run. Every case produced identical sorted cues. These timings isolate scheduling. They exclude waveform decoding and network effects such as throttling.

| Request slots | Time in minutes | Attempts | Successful results |
| --- | ---: | ---: | ---: |
| 1 | 95.70 | 11,200 | 11,200 |
| 2 | 47.84 | 11,200 | 11,200 |
| 3 | 31.88 | 11,200 | 11,200 |
| 4 | 23.91 | 11,200 | 11,200 |
| 3 with interruptions | 34.42 | 11,562 | 11,200 |

The last case forced 126 failures and 236 canceled requests. The harness simulated 204 manual restarts at the original width. The app itself requires a click to resume. Before posting a clip it reserves its duration against an existing local estimate, including other outstanding requests in the current attempt. Completed replies arriving out of order count immediately. A later resume checks their microphone timings and skips them.

A separate randomized local run completed 2,500 jobs with 69,197 unique clips, 4,385 stops and 6,428 failures. After every stop the remaining estimate matched a fresh scan. No successful request was repeated. This cannot guarantee a provider did not process an aborted upload.

Opening 2,400 simulated cues with 128 citations took a median 165 ms in a four-run local Edge comparison, down from 403 ms with flat rendering. Grouping the rows lets the browser skip layout of distant text. Search with text caching and grouped visibility took 24 ms per update, down from 180 ms. Timings include forced layout and exclude paint. Desktop English, 320 px German and 375 px Arabic checks verified section navigation, search, keyboard skip, copy, timestamps and plain text and Markdown downloads.

A separate 375 px test used a real three-participant test archive and intercepted API responses in Edge, Chrome and Firefox. One speaker joined at 12.64 seconds. Selecting the 56.86-second cue with individual mic playback enabled reached 44.22 seconds on that file. The same recap citation returned to 56.86 seconds on the mix. All three browsers reached both player positions within 14 ms. This measures player seek positions. Recognition accuracy is a separate question.

In each browser a separate 20-minute WebM recording restored byte for byte and yielded 56 speech clips after reload. Real Web Audio suspension and simulated page freezes exercised the interruption handler. All three browsers resumed twice, reconnected after an IndexedDB closure and stored both gaps. The decoded duration error was under 60 ms. Edge also passed the AAC/MP4 test. In Windows WebKit the required audio APIs were absent. The unsupported message and mix download remained available. The tests do not establish behavior on a locked phone or under physical iOS or Android interruptions.

### Extended recovery and compatibility

An Edge host and a late 375 px Edge participant used 0.15.0. A separate Chrome guest used 0.14.0, reloaded and rejoined. The local relay harness added 35 ms of delay. In a 2 h 45 min call, the harness suspended the host's Web Audio context 21 times. It observed the recording notices on resumption. No sample showed an excluded microphone. The archive marked 21.50 seconds of skipped wall time. ZIP export took 2.43 seconds. All four tracks decoded without errors. Endpoints differed from the recording clock by up to 164 ms. There was no silence lasting three seconds or longer in the mix.

Opening the 162,601,980-byte ZIP in Edge took 1.45 seconds. The local estimate took 32.57 seconds. Preparing WAVs took 40.61 seconds. All 1,146 clip boundaries agreed, with 6.84 hours of combined audio across the three mics. Neither pass reported a browser long task. No clips were uploaded.

The long call timed out clicking Leave after export, so the original recovery comparison did not run. Replaying that exported ZIP into a fresh recovery store, reloading and restoring reproduced every byte. A second replay doubled the input and used 39,647 chunks totaling about 325 MB. It also restored byte for byte. Both replays used completed audio files. They do not establish how much tail audio a crashed tab preserves.

One separate run timed out after 15 seconds waiting for a late arrival's recording notice. The test now checks joining separately, brings the host tab forward and explicitly closes the recordings dialog before leaving. Four subsequent mixed-version calls passed, including a 14-minute call with 12 interruptions. All four restored archives matched their originals byte for byte. The 14-minute run saved 12.26 seconds of gaps and all decoded endpoints were within 36 ms. The cause of the earlier timeouts remains unconfirmed.

A separate 5½-hour five-mic crash test was **inconclusive**. Its last confirmed sample at 5 h 25 min 10 s showed 332 MB, 38,870 chunks and 216 input swaps. The test did not return a recovered ZIP. I stopped its isolated browser after more than ten minutes without a result past the scheduled end. The log could not distinguish a browser or harness stall from an application issue. The benchmark now opens a fresh recovery tab, logs each phase and limits the wait.

Two shorter forced tab closures recovered all five microphone files and the mix. One ran for 416 seconds with 31 pauses and the other ran for 265 seconds with 21 pauses. Both marked every skipped interval. All twelve tracks decoded without errors and their ending positions were within 93 ms of the recording clock. All 83 estimated clips in the first archive matched the prepared WAVs. The shorter tests and separate large replay do not validate a 5½-hour crash recovery. Save a ZIP before closing the tab.

### Reproducing the local checks

- `npm run bench:parallel` replays fixed service delays with five logical microphones, verifies identical sorted results and checks estimates, retries, cancellation and bounded parallelism. Use `BENCH_CLIPS=11200` and `BENCH_SPEED=1` for a full-speed replay. These are simulated requests. The benchmark has no network or API key dependency.
- `npm run test:recap` opens two simulated hours of transcript with 2,400 cues and 128 citations. It checks navigation, text and Markdown downloads, keyboard access, search, timestamp targets and narrow layouts.
- `npm run bench:interruption` uses `RECORDING_SAMPLE` pointing at a short WAV. It exercises audio suspension, simulated page events, an expired recording notice and an IndexedDB connection loss. Use `RECORDING_BROWSER=firefox` or a Chromium executable in `CHROME_PATH`. Use `RECORDING_CONTAINER=mp4` on a supporting browser for AAC.
- `npm run bench:recording` accepts `RECORDING_INTERRUPT_INTERVAL` in seconds. Set `RECORDING_RECOVERY=1` and `RECORDING_ARCHIVE` to a local output path for restoration and export checks.

## Recording in 0.14.0

1. The organizer selects **More options → Record audio → Start recording**. In an open meeting any participant can start a recording. The recorder starts immediately. Other participants see an initial notice naming the recorder, then a red button in the existing header. Select it to see the details and stop recording. A fullscreen call or tile keeps that same button in view.
2. The [recording session](../recording-session.js) checks the sender against the admitted call. Each remote browser confirms notice delivery automatically. A new arrival joins the recording once their app displays the notice. Other tracks continue throughout. An outdated client or expired receipt excludes only that mic. The notice cannot verify personal consent. When a guest loses contact with the recorder, their app waits for a new notice. A missed heartbeat no longer requests a stop for the whole room. Closing or replacing the recorder's call connection finalizes the take.
3. The [audio graph](../recording-audio.js) uses the microphones already shared in the call. It excludes video, screen audio and speaker output. Each microphone feeds a mono destination and a shared compressor for the mix. A zero-valued input preserves the timeline through mutes. Switching microphones replaces only the input. One recorder per destination handles encoding independently of the WebRTC codec and network bitrate. The format preference is WebM with Opus, MP4 audio, then Ogg with Opus. [Recording destinations](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/createMediaStreamDestination) · [MediaStream Recording specification](https://www.w3.org/TR/mediastream-recording/)
4. On stop, download the mix alone or a [ZIP with stored entries](../recording-files.js). The ZIP includes that same mix and indexed, sanitized microphone filenames. Align the files using the offsets in `timing.json`. Offsets are in milliseconds on the recording device's clock. Recording a remote microphone preserves network dropouts. Two people at the same microphone will share a track. The archive contains participant display names and voices. It omits room links, user IDs, IP addresses and chat.

**Download before closing or reloading.** By default takes are temporary Blobs in the recording tab. You can download them after leaving or explicitly delete them. A crash or reload can lose them. The app requests chunks every three seconds and stops above 3 GiB to leave room for final chunks and the classic ZIP directory. The device can run out of resources sooner. Mobile backgrounding can interrupt recording. [MediaRecorder timing](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/dataavailable_event)

## Size and playback

The earlier estimate assumed five microphones at 48 kb/s each plus a 96 kb/s mix. Multiplying 336 kb/s by 3,600 seconds and dividing by eight gives **151.2 MB**. This release requests 32 kb/s per mono mic and 48 kb/s for the mix. The same arithmetic gives **93.6 MB per hour** including the mix, before container overhead. The actual encoder, variable bitrate, silence and browser affect the result.

Two 60-second tests in Edge 159 on the Windows AMD laptop used five looped public speech clips as microphone streams. One test rotated the shared microphone every six seconds with the other four muted. The other kept all five active. Time includes stopping the recorders and creating the archive in memory. Hourly figures extrapolate one minute in decimal MB.

| Five microphones | Mix | ZIP including mix | ZIP per hour | Finish and package |
| --- | ---: | ---: | ---: | ---: |
| One mic active at a time | 353 KB | 889 KB | 53.3 MB | 32 ms |
| All five active | 355 KB | 1,527 KB | 91.6 MB | 51 ms |

The .NET ZIP reader confirmed stored entries. Chromium originally omitted the duration. The exporter now adds 11 bytes to recognized streaming WebM headers for player duration metadata. Other layouts pass through unchanged. FFmpeg reported an Opus header warning with its default parser, then decoded 1,000 frames and 2,880,000 samples per file with zero decoding errors across all 12 files. The test in Edge independently checked duration, mono playback, the silent intervals and the mix.

Run `npm run test:recording` with the [browser harness](../README.md#run-locally). The call starts in two isolated browser contexts, verifies notices, changes which microphone is muted, and checks guest stop, checksums and decoded audio. A second take checks fullscreen controls, late arrivals without a pause, offsets, meeting end, export and deletion. The test uses fake devices and local relays.

## Reviewing longer recordings

Use `npm run bench:recording` with the browser harness. Set `RECORDING_SAMPLE` to a short local speech sample that you have permission to use. The test repeats it across five microphone inputs without playing it through the speakers. Set `RECORDING_SECONDS` for the wall clock duration. The default is 90 seconds. Set `RECORDING_ARCHIVE` to an unused local ZIP path to inspect the result. The fifth participant joins late. The second disconnects and returns. A source changes every 90 seconds. The test runs without a meeting server, physical devices or API calls.

For a call with three isolated browser profiles, use `npm run bench:recording-call` instead. The join harness uses simulated cameras, microphones and relays with real local WebRTC connections. It needs no sample file. Use the same duration and archive variables. A third participant joins on a phone-sized layout. A guest reloads and rejoins. The recorder toggles the microphone every 95 seconds and the camera every 450 seconds. The result must contain a mix and exactly three microphone tracks.

### Mute and rejoin regression

After room mute, rapid unmute and screen sharing, Edge sometimes marked a receiver track as muted even as its received audio energy increased. Trusting that flag alone produced a silent microphone file. The fix follows the sender's explicit microphone state, the admitted participant's room mute and the live track. Local device mutes still take priority. Older peers without the explicit flag still use receiver mute. In eight repeat calls the guest had audible speech during the expected intervals and silence in the muted interval. One of those successful calls had the stale receiver flag.

### Sustained tests on the Windows laptop

The first three-profile call lasted 61 minutes 31 seconds. It produced a 60,733,681-byte ZIP. The guest reloaded and rejoined at 22:47. The late microphone started at 01:03.424. All three individual tracks and the mix decoded in FFmpeg with zero errors. After applying the offsets, the last decoded samples fell within 65 ms of the recording clock. The mix had no silence of three seconds or longer. Local reopening through the app took 873 ms. Seeking to eight seconds before the end took about 153 ms.

A separate local mock returned HTTP 429 after 100 successful clips from that ZIP. Resume produced the expected 432 captions with 433 attempts total. Processing continued after closing the dialog. The WebVTT file included all three names even when the view was filtered. Selecting a late timestamp played the corresponding part of the mix. These checks cover request handling and timing. They do not measure recognition accuracy, provider latency or actual charges.

A second call on the release candidate lasted 82 minutes 2 seconds. The guest rejoined at 30:22. The final ZIP took 1.46 seconds to download locally and measured 80,898,048 bytes. Reopening it took 868 ms. Seeking near the end took about 215 ms. All four tracks decoded without errors. The endpoints were within 61 ms of the recording clock. The organizer track contained all 26 expected mute intervals. Neither guest track nor the mix had a silent stretch of three seconds or longer. Local extraction across three microphones produced 573 clips. Verification and extraction took 45.3 seconds without making any API requests.

For backwards compatibility, the five-input test started on the previous recorder and ran for 135 minutes while the call checks were running. It switched inputs 89 times and wrote 138,834,850 bytes. The recording clock finished 1.09 seconds behind wall time. All six WebM files decoded without errors. Adjusted for start offsets, their endpoints were within 52 ms of that clock. Each of the 54 silent intervals lasting at least three seconds in the mix matched a planned disconnect of the only active microphone. The new reader reopened this archive in 1.39 seconds. A late seek took about 524 ms. Edge verified the archive and extracted 1,596 clips locally in 126.5 seconds.

These were local tests in Edge 159 using simulated inputs. For the decoding checks, Python's ZIP reader verified the checksums and FFmpeg counted samples at 48 kHz with `-fflags +noparse+nofillin`. Endpoint agreement measures timing, not speech intelligibility or the accuracy of words in a transcript. A physical phone and device changes on real hardware still need field testing.

### Archive responsiveness

Edge 159 processed 106,649,100 bytes of repeated test audio. All 18 checksum runs agreed. The median of three runs dropped from 602 ms with the previous 1 MiB slices and byte loop to 184 ms with streaming and four-byte lookups. Eight-byte lookups took 376 ms.

A separate test packaged and reopened 106.65 MB in six tracks while sampling animation frames. Main thread processing took 492 ms to package and 495 ms to reopen at the median. The largest interval between frames on repeat runs reached 98 ms. A dedicated worker took 531 ms and 540 ms respectively, with a maximum frame interval of 17 ms across three trials. The app uses a worker from 4 MiB up when supported. These timings exclude writing a downloaded file to disk.

## Hosted processing in 0.14.0

Set a provider and key in **Settings → More → AI services** or open **Transcript and summary** on a recording. OpenAI is the default. Nothing is sent to an AI service just by recording, downloading, configuring keys or opening the dialog. Check permission to share the meeting before processing it. Saving a key writes it in plain text to this origin's local storage. **Use only in this tab** keeps a new key in memory until reload. See [key handling and recording privacy](../SECURITY.md#local-recordings-and-cloud-exports).

1. On **Transcribe**, the [clip extractor](../speech-audio.js) decodes one microphone at a time. It detects sustained energy in 20 ms windows, bridges short gaps and keeps about 240 ms of padding. It prefers a quiet split before 25 seconds. This conservative gate can include background noise. It can also miss very quiet speech.
2. A mono 16 kHz WAV clip goes to the selected provider. The request carries no participant label. [OpenAI speech to text](https://developers.openai.com/api/docs/guides/speech-to-text) uses multipart uploads with `gpt-transcribe`. [OpenRouter transcription](https://openrouter.ai/blog/tutorials/transcription-on-openrouter/) uses base64 JSON with `mistralai/voxtral-mini-transcribe-3-1` and requests segment timestamps. The app checks off each completed clip in this tab. A manual retry skips completed clips. An interrupted request may still incur charges.
3. The [subtitle writer](../transcript.js) combines microphone start offsets with clip times and any available segment times. Timing inside a longer text-only result is estimated. The app labels microphones by participant name, numbers duplicates and sorts by time, preserving overlaps. Export SRT, WebVTT or plain text.
4. **Summarize** sends a timestamped plain-text transcript including names as a separate step. It uses GPT-5.4 mini through OpenAI Responses or OpenRouter Chat Completions. Review the output before sharing. [OpenAI model](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [OpenRouter model](https://openrouter.ai/openai/gpt-5.4-mini)

### Extraction and integration checks

Edge extracted 64.7 seconds of audio from the five turn-taking tracks above, including padding. The five all-active tracks yielded the full 300 seconds. Extraction plus WAV verification on the turn-taking case took 840 ms. An hour-long WebM stress fixture made by repeating one microphone with adjusted timestamps produced 120 clips covering 777.34 seconds. Extraction took 6.98 seconds. The last cue ended at 3,600,000 ms. These figures exclude network time and provider processing.

The bounded WebM decoder uses a preceding cluster as preroll. The largest individual decode in the hour-long test was 21.36 seconds. Other formats use native whole-file decoding. Fragmented MP4 and Ogg smoke tests passed in Edge. A physical iPhone and longer non-WebM files still need testing.

The browser test uses real locally recorded fake microphones and intercepted provider responses. It checks key selection and removal, rejection and resumption, both request formats, caption timing, escaping, names and summary downloads. A separate preflight check found POST and authorization headers allowed at all four endpoints. That earlier run did not use credentials. The following live test used a separate budget.

## Live OpenAI check in 0.14.0

In an isolated Edge 159 profile the app opened a 96.415-second ZIP made from nine English [LibriSpeech test passages](https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy). These were clean read speech arranged in nine successive turns with three artificial microphone labels. The test used no meeting data. A test harness supplied authorization only at the two fixed OpenAI endpoints. No real credential was put in the page or its storage.

- All ten transcription requests returned HTTP 200. The browser received 211 words in 12.17 seconds. Against 211 reference words there were three word edits, a 1.42% word error rate after normalizing case, punctuation and the title Mr. This single sample cannot predict accuracy with overlapping voices or noise.
- All 19 caption starts matched a microphone and turn, allowing 300 ms of leading padding. SRT and WebVTT exports each contained 19 cues. The speaker came from the track. Timing within a longer text result remains approximate.
- A separate Responses request completed in 2.53 seconds and returned 892 characters including timestamps. It used 521 input and 225 output tokens. This checks the flow. Read speech cannot establish the accuracy of meeting decisions or action items.
- The local estimate counted 95.10 seconds in 10 clips. Rounding each request up to a second gave 101 seconds, matching the sum of the reported usage. At the [gpt-transcribe rate](https://developers.openai.com/api/docs/models/gpt-transcribe) of $0.0045 per minute and [GPT-5.4 mini rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini) of $0.75 and $4.50 per million input and output tokens, the estimated combined charge was $0.009. This is an estimate, not an invoice. The UI shows a transcription estimate only. OpenRouter uses a different model and displays the clip duration without a dollar quote.

## Local processing in 0.14.0

Set `RECORDING_ARCHIVE` to a test ZIP and use `npm run bench:transcription`. The harness blocks external traffic, opens the archive, runs a local estimate and then prepares the WAVs. It checks every clip boundary. It never calls the provider. Running the optional estimate and then transcribing requires two passes. Estimates keep energy levels for unfinished turns without retaining their audio. The estimate does not certify the archive or check speech quality.

For Chromium's streaming WebM layout the scanner retains up to seven cluster offsets and starts decoding before reaching the end of the file. A bounded queue processes up to four windows in order. The common mono Opus case counts 60 ms packets for preroll and checks the total sample count against the native decoder. An unfamiliar layout or a count mismatch takes the measured overlap path. Other containers and unrecognized WebM layouts still use whole-file native decoding. Long files on those devices can require significant memory.

| Test archive | Previous WAV pass | New WAV pass | New estimate |
| --- | ---: | ---: | ---: |
| 135 minutes, 5 mics | 163.16 s | 46.90 s | 46.39 s |
| 82 minutes, 3 mics | 75.12 s | 26.54 s | 16.42 s |

These separate Edge 159 comparisons on a 12-thread laptop included hashing the WAV output. All 2,169 clip times and WAV hashes matched exactly. Native decoder calls dropped from 6,048 to 3,028. The combined elapsed time improved by a factor of 3.24 under load. Browser CPU time changed little, from 256.6 to 252.8 CPU seconds. These timings measure local preparation, not network latency or battery life. On the 135-minute archive the median time to the first clip per microphone fell from 300 to 73 ms. JS heap samples rose from 26 to 36 MB during extraction and reached 25 MB during preview. They exclude native decoder memory.

## Recovery in 0.14.0

Use `RECORDING_RECOVERY=1` with `npm run bench:recording` to close the recording tab abruptly and restore the latest checkpoint in another tab. With `npm run bench:recording-call` the same option tests a normal stop, export, reload, restore, second export and deletion. Recovery is optional for each recording. [Storage and retention](../SECURITY.md#local-recordings-and-cloud-exports) explain its limits.

In four 20-minute Edge runs with five microphone inputs, the recovery tests ran in the middle. Capture used 183.16 and 184.35 CPU seconds without checkpoints. It used 193.21 and 193.68 CPU seconds with checkpoints. The mean difference was about 0.81 percentage points of a single logical core. The harness samples the CPU time of the same test browser processes before and after capture, excluding restoration and export. Set `RECORDING_PROFILE=1` to repeat. The largest observed interval between three-second chunks stayed under 3.07 seconds on all four runs.

A separate restart test closed an isolated Edge profile during a short recording. Reopening the profile restored 8.95 seconds of a 10.34-second take. Both files decoded. Advancing only the page clock by 25 hours triggered deletion. A further restart found no copies. Clearing a second tab removed a finished recording and left an active writer alone.

### Extended checks

A 3.5-hour call on one laptop used three isolated Edge profiles, test devices and local relays with a 35 ms delay. The third participant joined late in a 375 px window. A guest reloaded and rejoined after 78 minutes. The host alternated mute and camera state. No sample showed a microphone excluded by the notice protocol.

The original and restored archives were identical at 207,613,918 bytes. The initial ZIP export took 2.53 seconds and restoration took 3.03 seconds. The mix and all three microphone files decoded without errors. Adjusted endpoints were within 52 ms of the recording clock. No silence in the mix lasted three seconds or more. The restored ZIP opened in 1.45 seconds. The local estimate took 37.87 seconds and agreed with all 1,467 prepared clips. Concurrent active microphones totaled 8.74 hours of padded audio. No audio was sent.

In a separate four-hour recovery test, five simulated microphones played public test speech. One arrived late. The test rotated active microphones, disconnected a source every 75 seconds and swapped inputs 159 times. Closing the writer tab without calling finish left 28,396 chunks. Restoring them took 3.66 seconds. Exporting a 244,088,775-byte archive took another 1.00 second. The test used the initial checkpoint writer and the updated reader. The normal three-client test above used the updated writer.

All six WebM files decoded without errors. The mix retained 3 hours, 59 minutes and 57.06 seconds. Individual tracks ended between 2.83 and 3.85 seconds before tab closure after correcting for offsets. Each of the 96 silent intervals of at least three seconds in the mix began during a planned disconnect. Checkpoints are best effort. Other devices and interruptions can lose more. The recovered ZIP reopened in 1.24 seconds. Local estimation took 62.43 seconds and matched all 2,822 prepared clips. WAV preparation took 68.61 seconds. Edge reported no main thread tasks of 50 ms or more in either pass.

An Edge host on 0.14.0 also passed the recording suite with a 0.13.0 Chrome guest. A separate startup check alternated versions in four groups of three calls with a fresh Chrome guest each time. All 12 calls connected. Median time from Join to guest playback was 2.71 seconds on 0.13.0 and 2.78 seconds on 0.14.0. These small samples overlapped. They do not show an improvement to startup time.

### Browser checks

Each browser recorded the same public test speech on a loop for 15 minutes. Each recovery ZIP matched its original byte for byte. The estimate found 41 clips each time. The measurements cover mono WebM with Opus in these Windows test builds.

| Browser | Local estimate | Largest native decode | Decoder calls |
| --- | ---: | ---: | ---: |
| Edge 159 | 1.15 s | 21.24 s | 50 |
| Chrome 159 | 1.22 s | 21.36 s | 50 |
| Firefox 159 | 2.96 s | 6.99 s | 299 |

The Windows Playwright WebKit 27.2 build exposed neither MediaRecorder nor Web Audio. This does not establish support on Safari. Physical iPhone testing should include screen lock, a long take, an interruption and a recovered download.

## Earlier local Whisper benchmark

Local Whisper is excluded from 0.12.0. The following measurements are from a separate prototype.

The test page loaded [Transformers.js](https://huggingface.co/docs/transformers.js/en/installation) 3.8.1 from jsDelivr. It fetched [model files](https://huggingface.co/onnx-community/whisper-tiny/tree/main/onnx) from Hugging Face. Tiny's encoder and merged decoder total roughly 41 MB at Q8 or 76 MB at FP16, plus tokenizer and runtime. The app can avoid hosting those assets. The user still has to download them.

The first nine validation clips from the [LibriSpeech test subset](https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy) yielded 91.465 seconds and 211 reference words. Decode to mono 16 kHz, group whole utterances into five batches of up to 30 seconds, and run English transcription with a 130-token limit. Count word edits after lowercasing and removing punctuation except apostrophes. WASM used one thread. These are inference times only. Model setup took about 3.5 to 5.3 seconds here and depends on the network and cache.

| Model and execution | Time for 91.5 s | Word error rate | Projected minutes per hour of audio |
| --- | ---: | ---: | ---: |
| Tiny FP16 WebGPU, four runs | 8.06 to 14.44 s | 23/211 or 10.9% | 5.3 to 9.5 |
| Tiny Q8 WASM, two runs | 14.73 to 15.88 s | 46/211 or 21.8% | 9.7 to 10.4 |
| Base Q8 WASM, two runs | 30.86 to 32.15 s | 28/211 or 13.3% | 20.2 to 21.1 |

Base FP16 on WebGPU produced 189 word edits over the first 83 words and was stopped. A separate Tiny Q8 GPU trial also repeated text. These are results for the tested runtime and laptop. The small read-speech sample cannot establish accuracy in actual meetings.

I also decoded the one-minute WebM mix with rotating microphones in 246 ms and ran two 30-second windows three times. Tiny FP16 WebGPU took 5.34, 6.61 and 8.22 seconds per minute. Tiny Q8 WASM took 7.23 to 10.11 seconds and Base Q8 WASM took 18.45 to 23.68 seconds. The looped clips change mid-sentence, so this test measures speed only. The word error rates above apply only to intact reference clips.

**Prototype findings.** Tiny FP16 in a worker was promising for optional post-call processing. Validate the selected backend against a short reference clip and use WASM if necessary. Detect speech on each mic, pack related turns together and map words back to the timeline using the offsets. Keep overlaps. Five complete one-hour tracks would otherwise require up to five hours of input. Review names, dates and numbers before using the text to create a recap.

Keep the current meeting page's network restrictions. A separate static transcription page on its own origin could fetch pinned, integrity-checked assets after opt-in and cache them. Disclose the download and the connection to the CDN. Keep the audio on-device. Test with realistic multilingual conversations, different microphones, overlap and long silences before releasing. [Transformers.js remote assets](https://huggingface.co/docs/transformers.js/en/custom_usage)

## Sign-in and cloud research

**Identity and payment.** Sign in with ChatGPT offers identity and separate authorization for eligible plan-funded requests. Signing in does not give the app a general API key. The documented open-source integration uses a local callback and public-client OAuth. It accepts supported text, image and file inputs. It explicitly excludes audio, video, the Files upload API and transcription. A text recap may fit. [Quickstart](https://developers.openai.com/siwc/quickstart) · [Local sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) · [Preview limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

**Hosting matters.** OpenAI directs paid or remotely hosted apps to a separate application process. That includes the public GitHub Pages deployment even though the source is available. The local callback needs a listening process that a plain static page cannot provide. Website registration is limited to selected partners. There is no basis to assume partner sign-in unlocks a general-purpose transcription API. Eligible Pro and Business plans can separately claim credits for a linked API organization. [Deployment rules](https://developers.openai.com/siwc/token-sharing-open-source) · [Website partners](https://developers.openai.com/siwc/website) · [API credits](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)

**Browser checks.** These were unauthenticated HTTP OPTIONS checks with the Room to Meet origin and the relevant request headers. No keys, recorded audio or transcripts went to the providers. The responses allowed POST and the requested headers. This checks preflight only. Billing, full authenticated requests, response CORS, quality, latency and organization restrictions remain untested.

| Provider and path | Preflight | Possible use |
| --- | --- | --- |
| OpenAI `/v1/audio/transcriptions` | 200 | Multipart audio. WebM is accepted. Split large recordings into independently playable files within the 25 MB upload limit. [Speech to text](https://developers.openai.com/api/docs/guides/speech-to-text) |
| OpenRouter `/api/v1/audio/transcriptions` | 204 | Base64 audio in JSON. A distinct request format needs its own adapter. [Transcription on OpenRouter](https://openrouter.ai/blog/tutorials/transcription-on-openrouter/) |
| Anthropic `/v1/messages` | 200 | Reviewed text for a recap. I found no documented native speech transcription in Messages. Browser access requires explicit opt-in and may be restricted by the organization. [Messages](https://platform.claude.com/docs/en/api/messages/create) · [Authentication](https://platform.claude.com/docs/en/manage-claude/authentication) |

Claude sign-in also separates identity from billing. Selected plans include API credits. Linked billing involves backend integration. [Claude sign-in](https://platform.claude.com/docs/en/manage-claude/oauth-apps/sign-in-with-claude) · [Claude API credits](https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan) · [Linked billing](https://platform.claude.com/docs/en/manage-claude/oauth-apps/overview)

**Key handling.** CORS controls which browser origins can read responses. A key in local storage is accessible to scripts on other paths of this site. Prefer a short-lived credential where supported. OpenAI advises against long-lived keys in browsers. Version 0.12.0 saves keys in plain text for convenience. A dedicated origin, an in-memory option and an encrypted vault would offer additional protection. An unlocked key remains exposed to code on the page. Bind each credential to a user-confirmed HTTPS origin. Never let an invitation choose a destination or silently forward a key to a new endpoint. Require a separate decision to send audio or text, show the provider and data involved, and give people the opportunity to decline before transfer. [OpenAI key safety](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety) · [Same-origin storage](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy#cross-origin_data_storage_access)

## Further tests

- Measure drift, CPU, memory and camera frame rate in longer calls. Check playback in several editors. Exercise Bluetooth changes, microphone replacement, network loss and screen lock on real phones and laptops.
- Explore opt-in crash recovery with independently playable segments and explicit cleanup. Browser storage on this site is shared with other tools.
- Test speech detection and timestamp reconstruction across overlapping speakers and interruptions. Compare local transcripts to a human reference before offering a summary. Treat transcribed speech as data and never execute instructions from the recording.
