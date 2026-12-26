# Model Directory

VOXBRIDGE keeps every AI model out of the source tree. This folder is
recreated automatically by the engine on first start, and every sub-path
below is configurable (see the Models &amp; Providers settings page in the app).

Download the weights you want and drop them in place:

| Capability    | Path                     | Where to get it |
| ------------- | ------------------------ | --------------- |
| Transcription | `models/vosk/`           | https://alphacephei.com/vosk/models - unzip, e.g. `vosk-model-small-en-us-0.15` |
| Transcription | `models/faster-whisper/` | faster-whisper CTranslate2 models (also downloaded on first use) |
| Separation    | `models/demucs/`         | Demucs weights (auto-downloaded by torch.hub on first run) |
| TTS           | `models/piper/`          | https://github.com/rhasspy/piper - `.onnx` + `.onnx.json` voice pairs |

Nothing here is required for the app to boot: providers that lack a model
fall back honestly (e.g. eSpeak NG for TTS, basic FFmpeg separation) and
the UI always labels which engine is actually active.
