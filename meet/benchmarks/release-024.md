# Room to Meet 0.24.0

## Save and resume

Use **Download meeting ZIP** in the transcript window to keep audio, progress, captions, transcript and any summary in one file. Open it later from **Audio recordings**. Nothing is sent when you import it. Choose a provider and explicitly resume to send remaining clips. **Download ZIP** in the recording list still saves audio and timing only.

The meeting ZIP is **unencrypted**. Both downloads include every recorded microphone, even if you transcribed only one. See the [archive guide](meeting-archive.md) for privacy, size limits, storage warnings, corrections and a repeatable test.

## What we verified

- 778 automated tests passed. Browser checks covered audio inputs, participant notices, archives, recap, recording library and updating an existing installation.
- The archive test used a simulated provider. With one of three clips confirmed, reopening in a fresh page sent nothing. Resuming sent the other two. Editing a speaker or line invalidated the previous summary. Downloading again kept the correction and excluded stale text. This run did not measure transcription accuracy or provider latency.
- A recording check timed out waiting for a late guest during an overloaded eight-person benchmark. The check now separates admission from notice delivery. The notice timer now lets the browser paint before counting down. In three separate Chrome and Edge repeats, admission took 847, 799 and 1,047 ms. The recording notice followed in 193, 281 and 157 ms. The recorder still requires a current receipt for each microphone.
- An audio ZIP restored from a 0.23.0 recovery store matched the original. With a larger 117,969,626-byte test ZIP and 9,572 stored chunks, recovery took 1,994 ms. Closing the browser during deletion and opening it again left neither metadata nor chunks. A small fixture finished deletion too quickly to test interruption.

## Portable build

The [single HTML file](portable.md) is 16,987,607 bytes, or 11,768,589 bytes at gzip level 6. The offline rebuild matched. Hosted and standalone guests received camera and chat. The portable test exercised all five effect checks with no extra asset requests. A deliberately corrupted model failed closed and released the camera.
