# Portable transcription progress and recording storage

## Saving and reopening

In **Transcript and summary**, choose **Stop processing** to pause a transcription. Wait for any in-flight responses. Expand **Save meeting ZIP** and choose **Download meeting ZIP** to save the completed clips and audio together. The same button works after a transcript or summary is complete. The existing **Download ZIP** in the recording library remains audio and timing only.

The meeting ZIP contains every microphone, even those excluded from transcription. It also contains the mix, offsets, recording gaps, speaker names and progress. New exports include an SRT transcript and a plain text summary when available. You can still open older exports with additional text formats. The ZIP is unencrypted. Treat it like a copy of the meeting. The app exports no provider configuration, credentials or room links. Anything spoken or typed into the transcript can still be in the file.

Choose **Recordings → Open recording ZIP** on the home screen. No upload runs on import. An unfinished transcription keeps the original microphone selection. Choose **Estimate on device** to recheck timing locally. Check the provider and choose **Resume and summarize**. To skip the summary request, clear **More options → Include summary** before resuming. An inconsistent clip boundary blocks resumption. A request that was sent but never acknowledged can still be billed by the provider and sent again on resume. Confirmed clips, including replies that arrived out of order, are skipped.

If a summary is shown, expand **Review transcript**. Choose **Edit transcript**, then **Edit** on a line. A speaker rename applies to every line from that microphone. Changing the transcript clears any previous summary. Download a fresh meeting ZIP to keep edits after closing the tab. The optional browser recovery copy still contains only the recording and speaker names.

## Limits and checks

The existing recorder stops at roughly 3 GiB to keep the classic ZIP export usable. Its size warning uses the higher of requested bitrates and observed growth, allowing for about 15 minutes or at least 16 MiB of space. Only the recorder sees this warning. When browser recovery is enabled, a similar warning checks estimated remaining origin quota at setup and about once a minute during recording. Browser quota can be unavailable and does not measure free disk space.

The importer supports the original audio ZIP and a fixed list of additional text entries. It checks each entry's size, CRC and local and central headers. Each extra file is limited to 8 MiB. The transcription JSON is limited to 100,000 lines. The app builds the review from validated fields in that JSON and ignores the rendered contents of the other text files. Checksums can detect damage. They cannot authenticate a sender.

## Local benchmark

Run `node benchmarks/check-meeting-archive.mjs` with Playwright and FFmpeg available. The check blocks external requests, generates tones and substitutes local responses for the provider. Three fresh Chrome profiles exercised stopping after one confirmed clip, reopening and uploading just the two remaining clips, editing and summarizing, and reopening again to make an offline correction. Three distinct clips were submitted to the mock across those profiles. All nine languages fit the transcript and editing dialogs at 320 px.

A separate worker check in Chrome 159 used 14 MiB of inert data with WebM headers and 10,000 generated lines over a two-hour timeline. One local run measured 159 ms to package the audio ZIP, 303 ms to package the meeting ZIP and 216 ms to reopen the latter. The meeting ZIP added 2,252,270 bytes. These timings cover file handling only and vary with device load.

The three-person `npm run test:recording` check also simulated low local quota. The recorder saw a warning, the guest did not, and the recording still finished with three microphone tracks. No real storage exhaustion or paid service call was required.
