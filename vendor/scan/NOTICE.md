# vendor/scan — the page finder (self-hosted)

Five files copied unchanged from two npm packages (`npm pack`, unpacked outside the repo; no package script was run).
They are served from this site only: `scan.js` passes `assetBaseUrl` = this folder, so nothing is fetched from a CDN.

| File | From | SHA-256 |
|---|---|---|
| scanic-mlDetector.js | scanic@1.7.1 `dist/` | 0cb858223393166fc14f789676c82499bf3fc230f909feb72f0f68e01b8f7b76 |
| scanic-ort.wasm.min.js | scanic@1.7.1 `dist/` | 6d185727fae93105c8b91a1334c9c6767464776875a5937b48b9b5c41c348e6c |
| doccornernet_lean.ort | scanic-ml@0.2.0 `dist/` | 732eb8d02d83cc63efb3f9467f01e0c458205a89b2547de3870bc6db1a80c8b3 |
| ort-wasm-simd-threaded.wasm | scanic-ml@0.2.0 `dist/` | 8acb4d26fe0537379e83478e52b20e681035ca70a3eca45f2a147c19e1241f87 |
| ort-wasm-simd-threaded.mjs | scanic-ml@0.2.0 `dist/` | d6841aca121bba413020e1de9009c9e557cc8b424cc4b5d3ebfd8c5e0fec4fce |

3,522,348 bytes in all.

## Licences

- scanic 1.7.1 — MIT, (c) 2025 marquaye. Full text: [LICENSE-scanic](LICENSE-scanic).
- scanic-ml 0.2.0 — MIT.
- DocCornerNet code — MIT (mapo80).
- ONNX Runtime (onnxruntime-web, bundled in scanic-ort.wasm.min.js and the two ort-wasm files) — MIT, (c) Microsoft Corporation.

The model weights carry no licence of their own; the training set (mapo80/DocCornerDataset) lists MIDV-500, MIDV-2019 and SmartDoc as research use only.
