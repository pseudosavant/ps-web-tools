# Audio recording and meeting recaps

This design study covers the static Room to Meet app. It adds no recording, model downloads, account prompts or uploads.

## Recommended first version

Make recording optional, with one designated recorder on a desktop. Anyone with a supported browser could still participate. The recorder saves a mixed track for listening and one isolated track per participant for transcription or editing. Everyone else keeps the same connections and sends the same media as today.

1. The organizer requests a local recording. Show who will receive the files and whether the request includes transcription. Ask for explicit agreement from everyone before starting. Give participants a persistent indicator and a way to stop. Require a new decision for any cloud processing.
2. Pause before admitting a new participant until they agree. A decline, an older client that cannot acknowledge a request, a revoked consent or a recorder disconnect should stop capture without ending the meeting. Do not silently restart after a reconnect. The app cannot prevent someone from recording externally.
3. Let the recorder save the mix as a single file or download all tracks with a timing manifest in one archive. Use local identifiers and sanitized filenames. Never include invitation URLs, room secrets, IP addresses or private chat.
4. Offer **Create transcript on this device** separately after the call. Let the user correct names and wording and choose what to keep. A shareable recap should link decisions, owners, deadlines and open questions to the relevant transcript timestamps. Treat speech as untrusted data. Never act on instructions embedded in a transcript.

## Why this fits Room to Meet

[Media state](../media.js) already separates the local microphone, the remote microphone streams by peer and the screen-share streams. Tap each authorized microphone exactly once, before playback. Include the local microphone only while it is being shared. Keep shared tab audio off by default and offer a distinct track if everyone opts in. Avoid capturing the speakers or the meeting tab again.

Use one Web Audio context. Connect each participant to a dedicated recording destination and to a common mix bus with headroom and a limiter. Never route the local mic back to speakers. Record each stable destination with its own MediaRecorder. When a microphone is replaced, swap the input node and keep the destination track alive. Modifying the set of tracks on a running recorder can stop it. Probe recording formats at runtime, verify a short sample plays, and handle encoder failures. [Web Audio recording destinations](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/createMediaStreamDestination) · [MediaStream Recording specification](https://www.w3.org/TR/mediastream-recording/) · [Format support](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static)

Use the recording device's clock for offsets and record gaps, joins, mutes and reconnects. Match a returning participant by their verified identity, never a display name. A participant label identifies a microphone. Two people using one microphone still need speaker identification. Recording at one endpoint preserves network dropouts. Separate local captures on every device could improve fidelity later, at the cost of alignment, file transfer and recovery when people leave.

At an assumed 48 kb/s per microphone and 96 kb/s for the mix, a one-hour call with five microphones needs about 151 MB before container overhead. Nine microphones plus the mix would be about 238 MB. These are estimates. Check storage headroom and write incrementally to browser storage. Budget for export too. Offer explicit deletion and recovery, and clear temporary files after successful export when requested. Other apps under the same site origin can share storage access. For a sensitive deployment, isolate the origin or encrypt recovery files with a user-held key.

Test recovery with finalized segments. Arbitrary recording chunks may be unplayable alone. Count elapsed time with a clock because event cadence can change on screen lock or backgrounding. Stop and warn if writes stall or storage runs low. [MediaRecorder timing](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/dataavailable_event) · [Storage limits](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) · [Recording specification](https://www.w3.org/TR/mediastream-recording/)

## Transcription and summaries without running a server

**Most portable first experiment.** Run one local worker after the call. Detect speech in each isolated track, retain a little context around each turn, transcribe only speech windows and merge timestamps. Preserve overlapping turns. A single model can serve all speakers sequentially. Compare a small multilingual model with a larger model on names, numbers, accents, overlap and quiet speakers. With Transformers.js, WASM and WebGPU are both possible. One quantized Whisper Tiny encoder and merged decoder pair is about 41 MB before runtime and tokenizer files. Load only after an explicit request. Keep inference and assets local to the chosen deployment. [Transformers.js](https://huggingface.co/docs/transformers.js/index) · [Whisper Tiny files](https://huggingface.co/onnx-community/whisper-tiny/tree/main/onnx)

**Live captions later.** Test local transcription of short overlapping windows, initially only on an opted-in desktop. Keep the meeting responsive by letting transcription fall behind or finish after the call. Another option is for each device to transcribe its own outgoing speech and send only approved text through the existing encrypted data channel. That distributes the work but requires a capable device for every speaker. For a transcript-only mode, discard the short audio buffer as it is consumed. Browser speech recognition can accept a track in some implementations. Require explicit on-device support and a working language pack to avoid silently sending audio elsewhere. [Recognition from a track](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/start) · [Local processing](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally)

**Recaps.** Start with editable speaker-labeled text and a copy or download action. Users can review and redact before sharing text with their preferred assistant. On compatible desktops, try a local summary as an optional convenience. Check model availability, input size and hardware before offering it. [Chrome Summarizer API](https://developer.chrome.com/docs/ai/summarizer-api)

## Accounts and cloud costs

**OpenAI.** Sign in with ChatGPT offers identity and optional access to eligible plan-funded requests. The documented open-source flow explicitly excludes audio input and the transcription API. Remotely hosted apps have a separate participation process. A text recap may be worth pursuing if the deployment qualifies. [Plan usage](https://developers.openai.com/siwc/token-sharing-open-source) · [Current restrictions](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

Eligible Pro and Business subscriptions can claim API credits for a linked API organization. This is a separate way to pay for usage. Browser-based realtime transcription uses a short-lived client secret issued by a trusted backend. Never put a standard API key in the page, a meeting link or browser storage. A user-run local companion could authorize sessions or transcribe exported audio, but it would add a setup step. [API credit eligibility](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) · [Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription) · [API key safety](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety)

**Claude.** Sign-in shares approved identity information. API billing and credentials are separate. Selected plans include API credits, and linked billing requires backend integration. A reviewed text transcript is the simplest handoff for a recap. [Claude sign-in](https://platform.claude.com/docs/en/manage-claude/oauth-apps/sign-in-with-claude) · [Claude API credits](https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan) · [Linked billing](https://platform.claude.com/docs/en/manage-claude/oauth-apps/overview)

## Prototype checks

- Compare mix only, isolated tracks plus mix, and simultaneous transcription at two, five and nine participants. Measure audio gaps, drift, CPU time, memory, camera frame rate and data written over an hour.
- Test overlapping voices, repeated mute, push-to-talk, Bluetooth changes, unplugged microphones, network loss, same-name participants, late joins and a recorder leaving early.
- Verify playback, recovery and removal after browser termination, full storage, denied permissions and device lock. Include real iPhone Safari and Android Chrome before promising mobile recording.
- Test an offline transcription run with model files already available. Inspect network traffic to verify no audio, names or transcript text leaves the device. Confirm the rest of the meeting works with recording disabled and no model download.
