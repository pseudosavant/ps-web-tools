# Compare Room to Meet screenshots

Use two separate folders outside the repository. Keep the approved capture as the baseline. Use a fresh folder for each new run. Both folders need the JPEGs and `screens.json` produced by `join.mjs --screens`. Use matching browser builds, fonts, locales and GPU availability. For example, a machine without background effects can skip the Blur and Background images scenes.

From `meet` in PowerShell, set `PLAYWRIGHT_PATH` to the existing Playwright package if Node cannot resolve it. Set `CHROME_PATH` to the browser executable to use a local browser. Skip the first Node command if the new captures already exist.

```powershell
$env:SCREEN_BASELINE = 'C:\captures\approved'
$env:SCREEN_DIR = 'C:\captures\candidate'
node benchmarks/join.mjs --screens
node benchmarks/compare-screens.mjs
```

Open `comparison.html` in the new folder. Keep both capture folders in place. The report links to their files. Filter by result, device or scene name. Select an image to inspect it full size. `comparison.json` contains counts, metrics, thresholds and the coordinates of the busiest 32 × 32 patch. The comparison runs locally with the browser offline. It writes only these two reports.

## Reading the result

- **Failed** returns exit code 1. Check for missing manifests or images, duplicate entries, wrong image dimensions, clipped controls, horizontal overflow above 1 px, more than 8 px of extra vertical scrolling or a change to a stable scene. The layouts are 1440 × 900 and 390 × 844.
- **Review** marks changes above 1.8% in scenes with moving video, generated links, timings or live call UI. Visual differences in these scenes are advisory. Layout and coverage checks still apply.
- **New** identifies additional scenes. Both desktop and phone captures must be present.
- **Passed** means the changes are within tolerance. Small changes to text or low contrast colors may still need review.

A changed pixel needs an absolute difference above 32 in any RGB channel. A stable scene fails if more than 0.2% of pixels change, or if more than 512 pixels change in a single 32 × 32 patch. This catches localized changes such as a missing filled button. The comparison ignores pairs of green pixels in synthetic video and the centered 276 px invite QR pattern when its three finder marks stay in position. It does not test QR readability. If the generated code size changes, check the mask before accepting new captures.

For intentional design changes, inspect the flagged pairs before selecting the new folder as the next baseline. A simple negative test is to copy an approved folder to a disposable location. In the copy, replace `Home-phone.jpg` with `Join-phone.jpg`. The checker should flag Home on the phone and exit with code 1. Leave the approved captures untouched.
