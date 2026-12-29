# Where to cut continuous speech

The adaptive selector put **58 of 2,680** simulated cuts within 120 ms of a clean voice frame at or above −40 dBFS. The earlier selector put **424** that close. This measures the quiet space around each cut. Word recognition and sentence boundaries require separate checks.

## Reproduce locally

Use the [audio fixture instructions](paragraph-audio.md) through the `--make` step to generate the four one-minute WAVs. Skip the upload steps. From the repository root, run the [offline benchmark](clip-boundaries.mjs) with Node.js 25 and that directory.

```powershell
node meet/benchmarks/clip-boundaries.mjs $lab.FullName
```

The comparison needs no API key and sends no requests. Synthesizer and FFmpeg versions can change exact sample values.

## Procedure

* Start with the same English, Spanish, Mandarin and Hindi synthetic speech used for the paragraph tests. Test each clean WAV and four copies with seeded uniform noise at peak amplitudes 0.001, 0.01, 0.035 and 0.05 relative to full scale.
* Call both versions of the [app's cut selector](../speech-audio.js) with the same 20 ms frame powers. Move a hypothetical 25-second limit forward 260 ms at a time. This produces 134 positions per file and noise level. Windows overlap heavily. Some positions would never require a cut because a natural silence already ended the turn.
* Measure the quiet interval to each side using the original clean WAV. Keep the shorter distance. A frame counts as active at −40 dBFS or above. Repeat at −50 dBFS to include fainter sounds.
* Separately run the complete local preflight on all 20 inputs using decoded samples. Count the generated requests, total audio and duration rounded up per request.

The earlier selector looked for the quietest 120 ms in the last six seconds and centered cuts in near silence. The adaptive selector also looks for a sustained pause above the silence gate, such as a pause under steady background noise. It prefers the largest usable quiet margin on both sides and falls back to the earlier rule when no clear gap is found. Forced cuts use contiguous samples without adding overlap.

## Results

| Measure | Earlier | Adaptive |
| --- | ---: | ---: |
| Mean position of cut | 21.77 s | 21.77 s |
| Mean quiet margin at −40 dBFS | 293 ms | 403 ms |
| Margin under 120 ms at −40 dBFS | 424 | 58 |
| Margin under 80 ms at −40 dBFS | 119 | 9 |
| Margin under 40 ms at −50 dBFS | 61 | 100 |
| Directly adjacent to a frame at or above −50 dBFS | 30 | 16 |
| Estimated requests for the 20 inputs | 64 | 64 |
| Audio selected | 1,193.02 s | 1,193.02 s |
| Rounded duration | 1,222 s | 1,217 s |

The more sensitive test shows a tradeoff. The new selector made fewer cuts directly beside faint sounds but more cuts within 40 ms of them. At the two highest noise levels, the added noise can obscure the very soft sounds that the clean reference detects. The four voices and repeated pauses were used to refine the algorithm. Real rooms, microphones and spontaneous speech can behave differently. A pause can occur within a word, and a speaker can continue a sentence across clips.

The benchmark reads the baseline from Git commit `c58077f`. [Unit tests](../tests/speech-audio.test.mjs) also compare joined WAV payloads with the original PCM.
