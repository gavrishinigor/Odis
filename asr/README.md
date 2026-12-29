# Локальное распознавание ODIS

Выпуск Transformers.js 3.8.1 (Apache-2.0) и входящий в него ONNX Runtime Web (MIT) сохранены как статические файлы, без CDN при запуске. Модель Whisper Base multilingual, ONNX int8, источник onnx-community/whisper-base, точная ревизия 27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c, Apache-2.0 согласно карточке модели. Исходная Whisper: OpenAI, MIT.
Распознавание выполняется внутри Web Worker на устройстве (WASM SIMD, один поток). Аудио не покидает устройство. При первом запуске загружаются файлы со своего GitHub Pages, затем кэшируются. Без сетевых API и API-ключей.

Источники:
- https://github.com/huggingface/transformers.js/tree/3.8.1
- https://huggingface.co/onnx-community/whisper-base/tree/27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c
- https://github.com/openai/whisper
- https://github.com/microsoft/onnxruntime

Проверка релиза 0.8.0: в Chrome на Mac записан поток MediaRecorder (audio/mp4) русской синтетической фразы «На сегодня в двадцать два часа запиши посмотреть фильм». Локальный Worker вернул «на сегодня в 22 часа запиши посмотреть фильм», парсер сохранил «Посмотреть фильм», 29.12.2026, 22:00. После остановки HTTP-сервера новый Worker повторно распознал ту же запись из Service Worker Cache без сети. Реальный микрофон и производительность iPhone проверяет владелец.
