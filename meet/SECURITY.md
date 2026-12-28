# Room to Meet security review

This review covers the application's access checks and its use of the bundled peer transport. It is an internal review for the first public beta. It does not certify the transport library, cryptography, browser, hosting platform or public discovery services.

## What a link grants

- A guest link contains a reusable room secret. Anyone who receives it can look for the lobby. Automatic admission lets invite holders join a running call without another prompt. In an open room they can also start the call.
- The private start link additionally contains the organizer signing key. A person with a copy can take control from another browser. Use **Copy guest link** when inviting others. A display name is a label chosen by a participant.
- Both links store their credentials in the URL fragment. Treat the entire URL, QR code, clipboard contents and browser history as sensitive. Avoid putting links in public bug reports. A replacement invite opens a different room. The old invitation still works independently.
- The unlisted app URL is public. Access to a meeting depends on its invitation and admission settings. The organizer's address bar can contain the private start link. Send guests the invite from **Copy guest link** or its QR code.

## Checks before sharing

1. Preview can prepare lobby keys locally. On Windows, opening the create form or preview can also start one asynchronous [WebCodecs capability check](https://www.w3.org/TR/webcodecs/#codec-feature-fingerprinting) for a fixed VP8 configuration. The app discards the result. This check opens no device, peer connection or network socket. The transport starts on Join. An organizer's signing key must match the public key in the invite before discovery starts.
2. The lobby and active call use separate Trystero connections. Controlled rooms use an organizer-signed policy. Waiting guests receive a signed summary and proof of the sender's admission. The application withholds the full roster and active call secret. Approval requests reveal the guest's name to eligible approvers.
3. Admission grants bind the recipient, issuer and delegation key to a specific room, call, signed policy revision and credential commitment. A returning organizer must answer a fresh connection challenge. A new transport must establish presence again.
4. The active room verifies the local identity. Each outgoing target must have both a current, admitted lobby identity and a corresponding direct call connection. Media, chat and files use this second room. The direct signaling path checks current admission and the receiving connection's challenge.

## Removal and reconnection

Removal excludes the current identity from the signed policy. Automatic admission switches to organizer approval. The organizer generates a new active call secret and retires the old call transport. Remaining members exchange the new credential over verified lobby connections. The meeting ID and invitation stay the same. Video can pause briefly while the browsers reconnect. A file transfer may need to be offered again.

A browser seeing a newer signed commitment without the corresponding grant leaves the old transport and requests a fresh decision. A signed end closes the current call. Reusing its link starts a new call with a fresh ID and secret.

There is no central account or revocation service. A network partition can delay signed updates. Isolated peers can continue communicating until they receive an update or disconnect. Removal cannot erase data already received. Someone can return under a new identity and request admission. Keep approval enabled or lock entry when restricting access. A guest who possesses a private organizer link still has organizer authority.

## Exposure and retention

The lobby sends redundant encrypted setup messages through seven public relays. Any one responsive relay can carry discovery and the encrypted connection offers and answers. The browsers establish their secure WebRTC channel directly. The random 256-bit invitation secret stays out of these messages. Collecting traffic from multiple relays does not supply that secret. Public relays can share observers, so the design does not rely on their independence. The active call uses a separate secret shared with admitted peers. See [Trystero signaling](https://trystero.dev/docs/signaling-strategies/) and [peer authentication](https://trystero.dev/guides/self-certifying-identity/).

Discovery uses public Nostr relays and STUN. Services can observe network addresses and connection timing. Peer browsers can learn each other's network addresses during connection setup, including in the lobby. No TURN fallback is configured. Some networks cannot connect directly. See [WebRTC privacy considerations](https://www.rfc-editor.org/rfc/rfc8827.html#section-6.4).

Room to Meet keeps the active call secret in memory. Browser session storage holds a room-specific identity and delegation key for reconnection. Preferences, a display name and an optional replacement background can persist locally. Other pages hosted on the same origin share the browser's origin trust boundary. See [MDN on session storage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage). Protect the hosting account and review all scripts served on that origin.

The input selectors read the list of cameras and microphones locally. Device names stay on the page. Device IDs stay in memory unless you enable **Remember mic, camera and speakers in this browser**. This stores the IDs in local storage where other apps on the same origin can read them. Turning it off removes those preferences. Neither names nor IDs are included in signaling or diagnostics. If permission is needed, **Show devices** requests temporary access to the selected input type. This separate stream is never published. The page stops its tracks after enumeration, on cancellation or after a short timeout.

The app serves scripts, icons, translations and background models from the same site. It contains no analytics or advertising scripts. The site host can observe normal web requests. The browser omits the fragment from those requests. See [MDN on URI fragments](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment).

The saved meeting library stores the start fragment, creation time and optional calendar time in IndexedDB. Each record uses AES-GCM with a fresh IV per write and a non-extractable browser key. Its identifier is a digest of the room ID. The key lives in the same origin. Anyone using this browser profile or running scripts on this origin can still access the meetings. Storage can be lost. Keep a private backup if the room matters. The library has no server backup or cross-device sync.

The app saves rooms it creates while saving is enabled. Guest visits do not populate the library. To offer **Start as organizer** on a calendar visit, it compares the entire canonical guest link with a locally saved meeting. It checks again after an explicit click. Removing a record does not revoke any links.

Both copy actions rebuild the link from the invite and discard query parameters. Guest sharing, QR codes and calendar exports exclude the organizer key. Choosing a web calendar sends that provider a URL containing the guest credential and event details. The provider and browser may retain them. Opening the calendar panel alone makes no provider request. A downloaded private start file contains the full organizer credential in plain text.

Leaving the paste screen replaces the input to prevent Undo from restoring a previous link. The app also replaces chat and search fields between calls and resets key and transcript editors when closed. This does not clear browser history, the clipboard or saved credentials. Leaving a call clears the participant list, waiting list, reactions, notices, chat and transfer controls. The current invite remains available for rejoining. Closing the last lobby drops references from the peer identity and verification caches in this tab. Browser memory reclamation is outside the app’s control.

**Save diagnostics** downloads a local JSON file. It includes the app version, browser family, rounded startup measurements, connection counts and network quality summaries. It excludes identity keys, names, invitation links, IP addresses, messages, file names and raw error logs. During a call, the report also includes up to two minutes of recent events and aggregate progress through capture, effects, encoding, transport, decoding and playback. These counts come from existing browser statistics and frame callbacks. No image or audio samples are included. Leaving clears the history. The app does not upload reports.

**Clear saved data** removes the meeting library, saved name, preferences, background, saved API keys, this tab’s temporary keys and recordings, inactive recovery copies, generated text in this tab, cached language packs and this tab's rejoin credentials. Close other meeting tabs to discard their own session data. The offline app files remain installed. The action cannot erase history, clipboard contents, events in another calendar, saved reports or downloaded files.

## Local recordings and cloud exports

Recording is optional. The current recorder sends notices over the admitted call connection. An automatic delivery receipt makes that peer's microphone eligible for recording. The receipt only indicates that the app rendered the notice. It cannot establish that someone saw it or agreed. A late arrival, stale receipt or incompatible client cannot pause other tracks. A missing receipt excludes that microphone. The receiving audio graph schedules a cutoff if a receipt expires while timers are delayed. After an interruption, the app requires a new notice receipt to reconnect that microphone. The feature cannot prevent recording by another app or modified client. Check recording and sharing permissions separately.

By default recorded audio, captions and recaps stay in the recording tab until downloaded, cleared or explicitly sent to a service. Voices, names and microphone background sounds may be sensitive. Chat, video, screen audio, room identifiers and participant identifiers are excluded from the API payload. Spoken information may still identify people or include private data. The remote service and any provider it routes to can process uploaded data under their own policies. Recording, exporting, opening a ZIP and playing audio make no AI service requests.

When selected for an individual recording, [local recovery](recording-recovery.js) stores the audio, sanitized microphone labels, dates, offsets, recording gap durations and format information in IndexedDB on this origin. This is unencrypted application data. Other scripts on the same origin and people using this profile can access it. The recovery store excludes invitations, identities used by the protocol, API keys, transcripts and summaries. The recording tab holds a Web Lock. Other tabs cannot restore or clear a live writer through the app. Clearing cannot erase a copy already loaded in another tab.

The 24-hour window starts at the last saved chunk. Expired copies are removed when the app checks storage, including on launch. Closing the browser does not schedule deletion. Use **Delete** before leaving a shared device. Blocked storage, a full disk, interrupted writes or eviction can prevent recovery. A failed write leaves the last good checkpoint available. Keep a separate download.

The [ZIP reader](recording-import.js) accepts the flat, uncompressed structure written by Room to Meet. It checks the directory, local headers, names, sizes, container signatures, checksums and microphone offsets. It reads slices of the chosen file without extracting files to disk. Larger archives use a temporary worker. Canceling the job terminates the worker. Checksums can detect damage. They cannot authenticate the source. Use recordings from people you trust.

The [meeting ZIP](benchmarks/meeting-archive.md) is unencrypted. It includes the mix and **all** microphone tracks, even when you send only a selection for transcription. It also includes any saved progress, captions, transcript and summary. Opening one does not send audio or text to a provider. Review the selected tracks before resuming. Download a new ZIP to keep your corrections. Deleting local data cannot remove a downloaded copy. Playback uses temporary local URLs that are released when the dialog closes.

**Use only in this tab** keeps the supplied key in memory instead of writing it to local or session storage. Reloading or closing the tab discards it. The running page still needs access to send requests. A compromised script in that page or a privileged extension could read the key.

**Saved API keys are plain text in local storage.** Other tools under this exact origin, browser extensions with access and anyone with access to this browser profile may read them. Consider a dedicated origin, a separate profile, limited spending and revocable keys. [OpenAI recommends keeping keys out of client-side environments](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety). Remove keys when unused. Removing a key here does not revoke it with the issuer or erase provider records.

The [microphone selection](transcript-inputs.js) applies before local decoding and upload. A selection excludes source tracks. It cannot remove a nearby voice that another microphone picked up. Once the upload cursor advances, resuming uses the same selection and stable speaker labels. Estimation stores per-track totals and, for multi-window WebM files, byte offsets and sample ranges in memory. No decoded samples or retry state are added to the recovery store. Canceling a restore closes its reader and leaves the stored audio intact. Deletion commits up to 512 chunks at a time under the same per-recording lock. The first committed batch replaces the recording details with an expired entry. If cleanup stops, the remaining audio stays on the device until the browser runs cleanup again.

The two providers have separate keys and fixed HTTPS destinations. Invitations and peers cannot configure them. Uploads omit cookies and referrers, reject redirects and bypass caches. Summaries and transcripts are untrusted plain text. No returned markup, links or instructions run as code. Optional spelling hints go with each speech clip for that request. The app never supplies microphone names as automatic hints. Closing the dialog or switching providers clears the field. Hints are excluded from ZIP metadata, though recognized words can appear in the transcript. Summarizing or regenerating sends the full transcript, speaker labels, timestamps and selected interface language in a separate request. Opening a stored summary or changing the language never sends it automatically. Diagnostics omit audio, text and keys.

OpenAI transcription can have three requests in flight. Stop aborts outstanding requests but cannot retract received data or guarantee refunds. There are no automatic retries. The tab keeps track of completed requests, including responses received out of order. These checkpoints are lost on reload. Estimated cost is guidance. Provider pricing, billing for failed requests and later retries can change the total.

The recap displays a limited set of headings and lists using text nodes. A timestamp can only seek to an existing cue in local audio. Markdown export escapes common link and markup syntax. External viewers may still auto-link plain text. Review all generated text before sharing.

## Content from other participants

Chat uses a limited set of formatting elements and treats HTML and URLs as text. Large formatting trees fall back to plain text. File transfers require the recipient to accept an offer. Transfer checks bind the offer to the sender and the current peer connection, check chunk sizes and limit buffering. File contents are not scanned. Only accept files from people you trust.

## Regression checks

Run `npm test` in this folder. The transport, lobby, active call, discovery and session tests check invalid invites, ownership proofs, stale grants, replaced connections, delayed revocation, key rotation, missed grants, rejoining and ending calls. Media and transfer tests cover cancellation and sender revocation.

For each release, test a controlled meeting in four isolated browsers. Send video from the organizer, remove one guest, and confirm fresh video reaches both retained guests. Exchange chat between them. Reopen the invite in the removed browser and verify it receives no call media before approval. End the meeting and check that the waiting browser and both retained guests exit.
