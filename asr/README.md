# Offline ASR — ODIS 1.0.2

The browser uses Sherpa-ONNX WebAssembly (2.0.4), GigaAM-v4 Russian E2E CTC
(INT8; 240292341 bytes, Sber GigaAM, MIT, ONNX conversion Altushkins pinned
revision f19f6cc687410b5e9e5bb5953f8415feda43fc51), and an optional 2024
Russian small Zipformer (Alpha Cephei; 27 MB INT8, via sherpa-onnx). The latter
is a local fallback if the large model cannot be loaded. The model pipeline
uses 16 kHz mono PCM. Audio never leaves the browser.

`python3 tools/fetch-asr.py` materializes verified upstream assets in
`asr/assets/` (ignored in Git; no huge model blobs). This happens at build time
on GitHub Actions; the published PWA fetches only its own GitHub Pages URL.
GigaAM is split into four cacheable files to avoid repository/file size limits.
Source versions and SHA-256 values are pinned in the script.

Upstream sources:
- https://github.com/salute-developers/GigaAM
- https://huggingface.co/Altushkins/GigaAM-v4-onnx
- https://github.com/k2-fsa/sherpa-onnx
- https://pub.dev/packages/sherpa_onnx_web
- https://huggingface.co/alphacep/vosk-model-small-ru
