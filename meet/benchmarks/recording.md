# Meeting audio and local transcription tests

Room to Meet 0.11.0 adds local microphone recording. Transcription is a separate experiment. The app makes no model requests, asks for no API key and sends no recordings to a service.

## Recording in 0.11.0

1. The organizer selects **More options → Record audio → Start recording**. In an open meeting any participant can initiate a recording. The requester agrees by starting. Every other participant gets a fresh opt-in prompt naming the requester.
2. The [recording session](../recording-session.js) checks the sender against the admitted call and the current request. Everyone can stop. A decline, timeout or lost acknowledgement stops the take. A new arrival pauses capture while the app requests permission. Closing the recording connection finalizes the take. The feature cannot prevent external recording.
3. The [audio graph](../recording-audio.js) uses the microphones already shared in the call. It excludes video, screen audio and speaker output. Each microphone feeds a mono destination and a shared compressor for the mix. A zero-valued input preserves the timeline through mutes. Switching microphones replaces only the input. One recorder per destination handles encoding independently of the WebRTC codec and network bitrate. The format preference is WebM with Opus, MP4 audio, then Ogg with Opus. [Recording destinations](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/createMediaStreamDestination) · [MediaStream Recording specification](https://www.w3.org/TR/mediastream-recording/)
4. On stop, download the mix alone or a [ZIP with stored entries](../recording-files.js). The ZIP includes that same mix and indexed, sanitized microphone filenames. Align the files using the offsets in `timing.json`. Offsets and silent gaps waiting for consent are in milliseconds on the recording device's clock. Recording a remote microphone preserves network dropouts. Two people at the same microphone will share a track. The archive contains participant display names and voices. It omits room links, user IDs, IP addresses and chat.

**Download before closing or reloading.** Takes are temporary Blobs in the recording tab. You can download them after leaving or explicitly delete them. A crash or reload can lose them. The app requests chunks every three seconds and stops above 3 GiB to leave room for final chunks and the classic ZIP directory. The device can run out of resources sooner. Mobile backgrounding can interrupt recording. [MediaRecorder timing](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/dataavailable_event)

## Size and playback

The earlier estimate assumed five microphones at 48 kb/s each plus a 96 kb/s mix. Multiplying 336 kb/s by 3,600 seconds and dividing by eight gives **151.2 MB**. This release requests 32 kb/s per mono mic and 48 kb/s for the mix. The same arithmetic gives **93.6 MB per hour** including the mix, before container overhead. The actual encoder, variable bitrate, silence and browser affect the result.

Two 60-second tests in Edge 159 on the Windows AMD laptop used five looped public speech clips as microphone streams. One test rotated the shared microphone every six seconds with the other four muted. The other kept all five active. Time includes stopping the recorders and creating the archive in memory. Hourly figures extrapolate one minute in decimal MB.

| Five microphones | Mix | ZIP including mix | ZIP per hour | Finish and package |
| --- | ---: | ---: | ---: | ---: |
| One mic active at a time | 353 KB | 889 KB | 53.3 MB | 32 ms |
| All five active | 355 KB | 1,527 KB | 91.6 MB | 51 ms |

The .NET ZIP reader confirmed stored entries. Chromium originally omitted the duration. The exporter now adds 11 bytes to recognized streaming WebM headers for player duration metadata. Other layouts pass through unchanged. FFmpeg reported an Opus header warning with its default parser, then decoded 1,000 frames and 2,880,000 samples per file with zero decoding errors across all 12 files. The test in Edge independently checked duration, mono playback, the silent intervals and the mix.

Run `npm run test:recording` with the [browser harness](../README.md#run-locally). The call starts in two isolated browser contexts, checks decline before capture, changes which microphone is muted, and verifies guest stop, checksum and decoded audio. A second take checks fullscreen controls, a third participant, consent pauses, late track offsets, meeting end, export after leaving and deletion. The test uses fake devices and local relays.

## Local Whisper benchmark

The test page loaded [Transformers.js](https://huggingface.co/docs/transformers.js/en/installation) 3.8.1 from jsDelivr. It fetched [model files](https://huggingface.co/onnx-community/whisper-tiny/tree/main/onnx) from Hugging Face. Tiny's encoder and merged decoder total roughly 41 MB at Q8 or 76 MB at FP16, plus tokenizer and runtime. The app can avoid hosting those assets. The user still has to download them.

The first nine validation clips from the [LibriSpeech test subset](https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy) yielded 91.465 seconds and 211 reference words. Decode to mono 16 kHz, group whole utterances into five batches of up to 30 seconds, and run English transcription with a 130-token limit. Count word edits after lowercasing and removing punctuation except apostrophes. WASM used one thread. These are inference times only. Model setup took about 3.5 to 5.3 seconds here and depends on the network and cache.

| Model and execution | Time for 91.5 s | Word error rate | Projected minutes per hour of audio |
| --- | ---: | ---: | ---: |
| Tiny FP16 WebGPU, four runs | 8.06 to 14.44 s | 23/211 or 10.9% | 5.3 to 9.5 |
| Tiny Q8 WASM, two runs | 14.73 to 15.88 s | 46/211 or 21.8% | 9.7 to 10.4 |
| Base Q8 WASM, two runs | 30.86 to 32.15 s | 28/211 or 13.3% | 20.2 to 21.1 |

Base FP16 on WebGPU produced 189 word edits over the first 83 words and was stopped. A separate Tiny Q8 GPU trial also repeated text. These are results for the tested runtime and laptop. The small read-speech sample cannot establish accuracy in actual meetings.

I also decoded the one-minute WebM mix with rotating microphones in 246 ms and ran two 30-second windows three times. Tiny FP16 WebGPU took 5.34, 6.61 and 8.22 seconds per minute. Tiny Q8 WASM took 7.23 to 10.11 seconds and Base Q8 WASM took 18.45 to 23.68 seconds. The looped clips change mid-sentence, so this test measures speed only. The word error rates above apply only to intact reference clips.

**Recommendation.** Try Tiny FP16 in an opt-in worker after the meeting. Validate the selected backend against a short reference clip and use WASM if necessary. Detect speech on each mic, pack related turns together and map words back to the timeline using the offsets. Keep overlaps. Five complete one-hour tracks would otherwise require up to five hours of input. Review names, dates and numbers before using the text to create a recap.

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

**Key handling.** CORS controls which browser origins can read responses. A key in local storage would be accessible to scripts on other paths of this site. Prefer a short-lived credential where supported. OpenAI advises against long-lived keys in browsers. If evaluating user-supplied keys later, isolate the tool on a dedicated origin, keep credentials in memory by default, and consider an optional passphrase-encrypted vault for storage. An unlocked key remains exposed to code on the page. Bind each credential to a user-confirmed HTTPS origin. Never let an invitation choose a destination or silently forward a key to a new endpoint. Require a separate decision to send audio or text, show the provider and data involved, and give people the opportunity to decline before transfer. [OpenAI key safety](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety) · [Same-origin storage](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy#cross-origin_data_storage_access)

## Further tests

- Measure drift, CPU, memory and camera frame rate in longer calls. Check playback in several editors. Exercise Bluetooth changes, microphone replacement, network loss and screen lock on real phones and laptops.
- Explore opt-in crash recovery with independently playable segments and explicit cleanup. Browser storage on this site is shared with other tools.
- Test speech detection and timestamp reconstruction across overlapping speakers and interruptions. Compare local transcripts to a human reference before offering a summary. Treat transcribed speech as data and never execute instructions from the recording.
