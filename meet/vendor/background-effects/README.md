# Background effects dependencies

- MediaPipe Tasks Vision 0.10.32 and the version 1 Selfie Segmenter Landscape model use Apache 2.0. The floating-point 16 model is from the official Google distribution. [Tasks Vision package](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/0.10.32) · [Model documentation](https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter) · [License](mediapipe/LICENSE)
- Longpipe 0.0.29 supplies the model-only JavaScript module and its two imported chunks. Its Small model uses the floating-point 16 weights from Longpipe model release 0.0.5. [Longpipe package](https://www.npmjs.com/package/longpipe/v/0.0.29) · [Weight distribution](https://longpipe.dev/docs/self-hosting/) · [Code license](longpipe/LICENSE) · [Weights license](longpipe/WEIGHTS_LICENSE)

The MediaPipe ES module is bundled as `vision_bundle.js` so Python’s static preview on Windows serves it with a JavaScript content type.
