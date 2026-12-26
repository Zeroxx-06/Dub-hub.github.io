# VOXBRIDGE — Privacy

Your studio keeps your data on your machine. Concretely:

- **Media files** stay in `storage/projects/` on the local disk. Nothing is uploaded to
  any cloud bucket; there are no external storage integrations.
- **Transcripts, translations, speaker voices, glossary, presets, task history** live in
  `storage/voxbridge.db` (SQLite, WAL mode).
- **The owner password and PIN** are stored only as scrypt hashes in `storage/auth.json`.
  Session tokens are random values in `storage/sessions.json`; the cookie carries only a
  signed handle.
- **Provider API keys** live in the local database only, are masked in all API responses,
  and are used exclusively server-side to call the provider you configured.
- **What leaves the machine:** only the text of transcript lines, when a translation
  provider runs — sent to the endpoint you configured (OpenAI-compatible, Gemini, Ollama,
  LM Studio, or a local CLI provider). No audio, no video, no metadata is sent anywhere.
  Speech recognition, separation, diarization and synthesis run fully locally.
- **No telemetry.** No analytics, no crash reporting, no phone-home.
- **Cleanup:** the retention setting deletes bulky intermediate WAV files after the
  configured number of days. Transcripts, translations and exports are never
  auto-deleted. Deleting a project removes its media, intermediates and exports
  permanently from disk.

Voice cloning is gated: it requires an explicitly installed backend *and* your stored
confirmation that you have the legal right to clone the reference voice.
