# Paired blur pass timing

The [paired profiler](pair18.mjs) compares two shaders while both have the same workload, input frame, mask and render target. Run the original shader twice first to measure noise. Then compare one change at a time. Both draws run even in the control case.

## How it works

The worker runs inference and temporal refinement once per frame. It draws the two foreground exclusion passes into the same quarter-size target. Horizontal and vertical blur run once. It then draws both composites to the same display target. The original draws first on the first frame. Both pairs reverse order on every subsequent frame. Each batch of eight frames gives four draws in each position.

The second draw overwrites the first in each pair. The blur uses the last exclusion result. Both composites see that same result. Each frame produces only one bitmap. This setup reduces drift from changes in workload, temperature and GPU clocks. It still allows cache, ordering and timer effects. On an eight-frame loop a given frame always has the same draw order. Compare with a single repeated frame when checking a small difference.

WebGPU uses two additional render passes per frame with separate automatic bind group layouts. Each pair shares a single target view. WebGL times identical uniform and program setup for both draws. The next query starts immediately after the pair. That shifts some setup time into the horizontal and presentation measurements compared with an unpaired run. Neither backend adds a synchronization point between the two draws.

## Running a comparison

Use the [study 17 fixture setup](STUDY17.md) and run these commands from the meet directory. The tests use mock devices. The benchmark needs the recorded fixtures and a GPU with timing queries.

~~~powershell
$env:SOURCE18 = '17'
node --test benchmarks/hd/pair18.test.mjs
$env:SUITE = 'burst'
$env:STUDY18 = 'profile'
$env:HD_OUTPUT = '1'
$env:MOVE18 = '1'
$env:RUNS = '2'
$env:CASES = 'v448_small_streamHold~stock~single~~shipped+paired18,v448_small_streamHold~stock~single~~shipped+paired18+edge18'
npm run --silent bench:hd
~~~

Use `control+paired18` for WebGL and `shipped+paired18` for WebGPU. Append `+edge18`, `+cofactor18` or `+cover18` on either backend. WebGPU also allows `+sample18` in place of `+edge18`. Combine a coverage test with a guidance change only after testing them separately. For 720p set `HD_OUTPUT` to `0`. For a single repeated frame set `MOVE18` to `0`.

The trial runner saves the renderer source immediately before applying [the blur variants](blur18.md). It calls `await compare18(trial,dir,opts,baseline)` after [profiling](profile18.mjs). The helper validates the complete profiled renderer against the saved baseline and requested variant before changing the trial map. It supports blur with standard target layouts. Staged corrections, alternative target formats and input or queue variations are excluded.

## Reading results

The device table reports milliseconds per frame, averaged within each eight-frame batch. Compare these fields within each blur strength.

| Pass | Original | Candidate |
| --- | --- | --- |
| Exclusion | `isolateBase` | `isolate` |
| Full-size composite | `compositeBase` | `composite` |

Check the method and valid batch count. Ignore disjoint and CPU-only samples. Each batch uses 32 extra slots within the existing capacity of 256 WebGPU timestamps. The profiler rejects overflow. The reported medians and 90th percentiles summarize each field separately. Subtracting those values gives an estimate of the cost change. Calculating percentiles of paired differences would require retaining each batch.

Both extra draws contribute to worker time. Evaluate actual throughput with ordinary unpaired timing. Verify pixels in a separate RGB replay because the visible result alternates between the original and candidate.
