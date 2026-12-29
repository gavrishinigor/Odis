# Local speech recognition
ODIS 0.8.1 uses Vosk Russian small 0.22 (Apache-2.0), via vosk-browser 0.0.8 (Apache-2.0).
The original model archive SHA256: 961d5ff98a17f4aa6de69864d0aa71fa5bac682301d2b5d17a3f24c5c99a46d4.
Source: https://alphacephei.com/vosk/models ; mirror: https://huggingface.co/rhasspy/vosk-models/tree/e7ac2109d134b5f2404ba95389b2fb51916d4cab/ru .
Runtime source: https://registry.npmjs.org/vosk-browser/-/vosk-browser-0.0.8.tgz
https://github.com/ccoreilly/vosk-browser ; https://github.com/alphacep/vosk-api .
Original files are repacked without model changes (Vosk browser requires model/ in gzip tar).
Runtime and model are served solely from ODIS and cached for offline use.
