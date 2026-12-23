# Optional camera framing

The [framing worker](../../framing-worker.js) fetches these two files from the same site only for an eligible camera when framing is enabled. It checks both downloads using subresource integrity.

| File | Source | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `yunet.bin` | Repacked YuNet weights | 205216 | `27e3afa292a867c379e9c95b4be7eb56d7d48ee3f5578440d9dc94a7e86688ad` |
| `yunet.wasm` | Room to Meet SIMD kernels | 6819 | `4c130aff85600d83803e0bd13141a738ac7b84b28a494028708a98b1ca3f2f3b` |

The original [YuNet detector](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) is copyright 2020 Shiqi Yu. Its [MIT license](LICENSE) applies to the repacked weights. Keep this notice with any redistribution. The input is `face_detection_yunet_2026may.onnx`, SHA-256 `ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0`. The packer retains the confidence, bounding box and horizontal eye coordinates.

To rebuild, follow the [framing study setup](../../benchmarks/hd/framing21.md#reproduction) for the input model and build tools. Run [framing21-build.mjs](../../benchmarks/hd/framing21-build.mjs) using ONNX Runtime Web 1.22.0 and WABT 1.0.37. Copy `framing.bin` and `framingboth.wasm` from the build directory. The latter uses paired outputs, four-pixel depthwise filters and strict FP32 arithmetic. The web app needs neither build dependency.
