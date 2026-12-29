# Room to Meet 0.28.0

## Reading and playing a recording

- **Review transcript** and **Copy transcript** show a name and timestamp at the start of each speaker turn. A long explanation can continue across multiple transcription requests. A new voice, a recording interruption or a gap longer than 450 ms starts a new turn. The app uses the available audio and provider timings to detect these boundaries.
- **Download transcript** and the SRT in **Save meeting ZIP** keep timed subtitles. The app uses sentence boundaries for shorter blocks during continuous speech. A sentence without punctuation can produce a longer subtitle. Times within a text-only response are estimates. Overlapping voices keep overlapping timestamps.
- **Recordings** shows one save reminder for the audio or notes still at risk. When the results are available, choose **Summary and transcript**. A recovery copy contains audio and speaker names. Save the meeting ZIP to keep the text as well.
- Use the track picker to hear the mix or an individual microphone. Drag the slider or use the arrow keys for one-second steps. Shift with an arrow key moves ten seconds. Playback volume and mute affect the preview only. On narrow screens, use device volume and the player's mute button.

## Checks

- All 820 unit tests passed. The [speaker turn tests](../tests/speaker-turns.test.mjs) cover older fragments, multiple clips, gaps, overlapping speakers, edits and renames. Replaying a separate 22-line example produced one complete turn and 12 subtitles. Every internal subtitle boundary ended a sentence.
- The [library check](check-recording-library.mjs) verified a citation and timestamp search inside one continuous turn, copying, track selection, one save reminder, and layouts across nine languages. [Player checks](check-player.mjs) in Chrome and Edge exercised keyboard and touch seeking, mute, volume, error recovery, track changes and releasing the playback URLs.
- [Recording](check-recording.mjs) and [archive](check-meeting-archive.mjs) checks covered both provider adapters, partial results and retrying a summary without uploading any of the four audio clips again. A 10,000-cue meeting ZIP reopened with all 10,000 source cues.
- [Screen captures](screens.mjs) covered 81 states at 1440 × 900 and 390 × 844. No clipped buttons or horizontal overflow were detected. All 108 accessibility cases passed. Both the hosted and portable layouts passed 144 toolbar checks.
- The [portable file](portable.md) is 17,068,790 bytes, or 11,795,024 bytes with gzip level 6. This adds 4,707 compressed bytes over 0.27.0. An offline rebuild matched its checksum. The portable call passed with no unexpected requests. The [upgrade test](check-update.mjs) loaded 0.28.0 in one navigation while 0.27.0 was still open. The [recovery test](recovery-upgrade.mjs) restored three tracks saved by 0.27.0 after a browser restart and verified a byte-for-byte identical ZIP.

These checks used synthetic recordings, simulated provider replies and browser viewports on one Windows laptop. They do not measure transcription accuracy or playback on physical phones.
