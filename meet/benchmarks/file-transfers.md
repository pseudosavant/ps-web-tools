# File transfers

The transfer uses four acknowledged chunks of 256 KiB at most per recipient. Each confirmed chunk opens one slot. Another file waiting for the same person gets a turn after the current window drains. Older clients can still use a single chunk. The receiver confirms bytes only after storing them in order.

An audio warning stops further data requests. After the warning clears, the sender checks again after 400 ms. It sends only one chunk at a time for the next 1.5 seconds. Short pauses keep the same transfer. Canceling a slow file read releases the queue for that person.

The interface estimates speed from completed bytes over intervals of at least 500 ms. A pause or eight seconds without progress hides the estimate. The existing 90 second receive timeout releases incomplete data. A sender can explicitly offer a failed file again for up to five minutes in the same tab. The action needs the original authenticated participant, connection and session. It creates a new offer that requires acceptance and starts at byte zero. Clearing, canceling, leaving or changing connections invalidates the option. Unconfirmed final delivery requires checking with the recipient.

## Local benchmark

Run in `meet` with `PLAYWRIGHT_PATH` set to an existing Playwright package and `CHROME_PATH` pointing to Chrome. No camera, real microphone or external signaling is involved.

```powershell
$env:FILE_VERIFY = '1'
node benchmarks/join.mjs --files
```

The fixture joins a desktop and a 390 px phone viewport with synthetic microphones and real local WebRTC connections. Each timed transfer starts at Accept and ends when the browser starts the automatic download. The test verifies every byte afterward. It checks the inbound audio energy and the percentage of received samples concealed by the browser in each direction. `FILE_VERIFY=1` also exercises cancellation during a pending read, failure, a fresh offer and acceptance, estimates and layout.

For a timing comparison, leave `FILE_VERIFY` and `FILE_WINDOW` unset. Set `FILE_MIB=32` and `FILE_REPEATS=2`. To measure the old version set `MEETING_ROOT` to the `meet` folder from `a6496f2`. Start a fresh browser for each pair. The order here was old, new, new, old.

| Chrome 159 on one Windows laptop | Seconds per 32 MiB transfer | Median | Highest audio concealment |
| --- | --- | ---: | ---: |
| 0.21.0 | 10.38, 6.12, 5.82, 7.68 | 6.90 s | 1.42% |
| Sliding window | 5.01, 5.97, 5.21, 3.35 | 5.11 s | 0% |

Median elapsed time fell by 26% in this sample. These short local runs varied with other activity on the machine. They do not establish audio quality or performance on a remote network.

A separate three-transfer check with 16 MiB files varied `FILE_WINDOW` in the intercepted sender script. Two, three and four chunks gave median rates of 4.79, 4.61 and 4.52 MiB/s. Peak audio concealment was 1.75%, 0.81% and 0.81% respectively. Reducing the default window showed no consistent audio benefit in that test. The four-chunk maximum leaves room to overlap round trips on slower links.
