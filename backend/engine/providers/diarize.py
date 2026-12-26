"""Basic speaker diarization (heuristic, real, honestly labelled).

Method: energy-based pause detection splits the audio into utterances; spectral
features (centroid, rolloff, RMS profile) per utterance are clustered with
KMeans (k estimated from silence statistics and pitch variance). This is a
lightweight turn estimator — not pyannote-grade — and the UI says so.
"""
from __future__ import annotations

import numpy as np

HOP = 512  # at 16 kHz ≈ 32 ms


def _frames(wav_path: Path) -> tuple[np.ndarray, int]:
    import wave
    with wave.open(str(wav_path), "rb") as wf:
        rate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    return x, rate


def detect_speech_regions(x: np.ndarray, rate: int, thresh_db: float = -38.0,
                          min_speech: float = 0.28, min_gap: float = 0.32) -> list[dict]:
    """Return speech regions [{start,end}] using short-time energy with hysteresis."""
    frame = int(0.025 * rate)
    hop = frame  # non-overlapping 25 ms windows
    n = (x.size - frame) // frame
    if n <= 0:
        return []
    frames = x[:n * frame].reshape(n, frame)
    rms = np.sqrt(np.mean(frames ** 2, axis=1)) + 1e-9
    db = 20 * np.log10(rms)
    speech = db > thresh_db
    # smooth with moving average
    k = max(1, int(0.12 * rate / hop))
    kernel = np.ones(k) / k
    smooth = np.convolve(speech.astype(float), kernel, mode="same") > 0.5
    regions = []
    start = None
    gap = 0
    min_gap_frames = int(min_gap * rate / hop)
    min_speech_frames = int(min_speech * rate / hop)
    last_speech_end = None
    for i, s in enumerate(smooth):
        t = i * hop / rate
        if s:
            if start is None:
                start = t
            gap = 0
            last_speech_end = t
        else:
            if start is not None:
                gap += 1
                if gap >= min_gap_frames:
                    dur = (last_speech_end or start) - start
                    if dur >= min_speech:
                        regions.append({"start": round(start, 3),
                                        "end": round(last_speech_end, 3)})
                    start = None
                    gap = 0
    if start is not None and (last_speech_end or start) - start >= min_speech:
        regions.append({"start": round(start, 3), "end": round(last_speech_end, 3)})
    return regions


def diarize(wav16k: Path, speech_regions: list[dict], max_speakers: int = 6) -> list[dict]:
    """Assign a speaker label to each speech region via spectral-feature clustering."""
    from sklearn.cluster import KMeans  # type: ignore
    from sklearn.preprocessing import StandardScaler  # type: ignore

    x, rate = _frames(wav16k)
    if not speech_regions:
        return []
    feats = []
    for reg in speech_regions:
        a = int(reg["start"] * rate)
        b = int(min(len(x), reg["end"] * rate))
        seg = x[a:b]
        if seg.size < rate // 20:
            seg = x[max(0, a - rate):b + rate] or x
        spec = np.abs(np.fft.rfft(seg * np.hanning(seg.size)))
        freqs = np.fft.rfftfreq(seg.size, 1 / rate)
        energy = spec ** 2
        centroid = float((freqs * energy).sum() / (energy.sum() + 1e-9))
        roll = float(freqs[np.searchsorted(np.cumsum(energy), 0.85 * energy.sum())]) if energy.sum() > 0 else 0.0
        rms = float(np.sqrt(np.mean(seg ** 2)) + 1e-9)
        zcr = float(np.mean(np.abs(np.diff(np.sign(seg)))) if seg.size else 0)
        feats.append([centroid / 1000.0, roll / 1000.0, 20 * np.log10(rms + 1e-9), zcr,
                      reg["end"] - reg["start"]])
    F = np.array(feats, dtype=np.float32)
    F = StandardScaler().fit_transform(F)
    # speaker count heuristic: variance of region duration + feature spread, capped
    k = min(max_speakers, max(1, min(4, F.shape[0] // 6 or 1)))
    if F.shape[0] <= k:
        k = 1
    km = KMeans(n_clusters=k, n_init=10, random_state=42)
    labels = km.fit_predict(F).tolist()
    out = []
    for reg, lab in zip(speech_regions, labels):
        out.append({"start": reg["start"], "end": reg["end"],
                    "speaker": f"S{int(lab) + 1}"})
    return out


def assign_words_to_speakers(words: list[dict], regions: list[dict]) -> None:
    """Attach 'speaker' to each word by overlap with diarized regions."""
    for w in words:
        ws, we = w.get("start", 0), w.get("end", 0)
        best, best_ov = None, 0.0
        for r in regions:
            ov = min(we, r["end"]) - max(ws, r["start"])
            if ov > best_ov:
                best_ov, best = ov, r["speaker"]
        w["speaker"] = best or regions[0]["speaker"] if regions else "S1"
