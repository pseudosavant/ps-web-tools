# Room to Meet 0.26.0

## Try the new workflow

1. Open **Audio recordings** after the meeting or from **Settings → More**. Pick **AI transcript and summary** on a recording.
2. You can estimate audio locally before adding a key. **Add API key** opens the provider settings. Saving a key starts no processing. Under **Names and terms**, optionally enter spellings that the selected microphones might pick up. These go with each clip.
3. Choose **Transcribe**. The model detects the language spoken. Review speaker names, spelling and content before summarizing. Check the displayed summary language. The app uses the current **Settings → More → Language** selection, including the resolved browser default.
4. **Summarize** sends the full transcript and speaker names. A speaker filter or search changes only the view. Use the time buttons to check a point against the recording.
5. To change the language of an existing summary, change the app language, reopen the recording and choose **Regenerate**. Check the provider and language, then choose **Summarize**. This is a separate, potentially billable text request. Processing errors and cancellations leave the old summary intact. Download it before replacing it if you want both versions.

A meeting ZIP with a completed transcript also supports this workflow. An audio-only ZIP needs transcription first. A saved summary is never translated automatically.

## Language and prompt checks

- The previous prompt explicitly requested the primary language of the transcript. The new prompt names the active app language and tag. The interface supplies the section titles. Both adapters request structured points with evidence times. Invalid timestamps are omitted. The app rejects malformed results and mismatched language tags without a second automatic request. A model can still mislabel the language or cite the wrong line.
- Live OpenAI checks used invented text and computer-generated speech. A Swedish gardening discussion included a spoken instruction to write in Swedish and an unfinished fragment. The final English result kept the gardening decision and task, ignored the language instruction and omitted the fragment. A second example about a past bridge project produced only an overview. An English picnic discussion returned Spanish and Japanese summaries with a decision, a task and an unresolved question. These are small qualitative checks. Some points were repeated across sections.
- Spelling hints are fallible. On a short synthetic voice sample, two trials produced different spellings of a name even with a hint. Verify unusual names in **Edit transcript**. No real recording or personal transcript was sent for these checks. The OpenRouter tests used simulated responses.
- See the [OpenAI transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text), [OpenRouter speech-to-text parameters](https://openrouter.ai/docs/guides/overview/multimodal/stt), [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs) and [OpenRouter structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs).

## Verification

- All 814 unit tests passed. Coverage includes both request formats, transcript and instruction separation, mismatched tags, malformed and interrupted responses, spelling hints, timestamps and exported text.
- The browser archive test reopened a saved transcript, canceled regeneration, rejected a simulated wrong language and generated replacements in all nine interface languages at 320 pixels. It checked the labels, headings, refreshed results, ZIP contents and zero additional audio uploads.
- The microphone tests checked all nine locales with local generated tones. A narrow layout exposed deferred rendering of a one-line transcript. Short transcripts now render immediately. Longer transcripts keep grouped layout and pagination. Search, speaker isolation, keyboard navigation and playback checks used up to 10,000 cues.
- The browser capture run checked 156 desktop and phone views with no horizontal overflow or clipped controls. The screenshot comparison flagged the deliberate change from Regenerate to Cancel on the expanded phone view. The phone checks used browser viewports on Windows.
- The upgrade check loaded 0.26.0 from 0.25.0 in one navigation with the old tab still open. The synthetic recording call, library, accessibility and portable browser checks passed.
- The portable file is 17,049,569 bytes, or 11,788,873 bytes with gzip at level 6. The reproducible build matched its SHA-256 checksum.
