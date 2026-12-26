"""Subtitle generation: SRT / VTT / ASS / TXT / JSON. All real formatting."""
from __future__ import annotations

import json


def _fmt_srt_time(t: float) -> str:
    ms = int(round(t * 1000))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _fmt_vtt_time(t: float) -> str:
    ms = int(round(t * 1000))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def _fmt_ass_time(t: float) -> str:
    cs = int(round(t * 100))
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, cs = divmod(rem, 100)
    return f"{h:d}:{m:02d}:{s:02d}.{cs:02d}"


def build_srt(segments: list[dict]) -> str:
    out = []
    for i, seg in enumerate(segments, 1):
        out.append(str(i))
        out.append(f"{_fmt_srt_time(seg['start'])} --> {_fmt_srt_time(seg['end'])}")
        out.append(seg["text"])
        out.append("")
    return "\n".join(out)


def build_vtt(segments: list[dict]) -> str:
    out = ["WEBVTT", ""]
    for seg in segments:
        out.append(f"{_fmt_vtt_time(seg['start'])} --> {_fmt_vtt_time(seg['end'])}")
        out.append(seg["text"])
        out.append("")
    return "\n".join(out)


def build_ass(segments: list[dict], style: dict | None = None) -> str:
    st = {
        "font": style.get("font", "Noto Sans") if style else "Noto Sans",
        "size": style.get("size", 48) if style else 48,
        "primary": style.get("color", "&H00FFFFFF") if style else "&H00FFFFFF",
        "outline": style.get("outline_color", "&H00000000") if style else "&H00000000",
        "outline_width": style.get("outline", 2) if style else 2,
        "bg": style.get("background", 0) if style else 0,
        "align": style.get("align", 2) if style else 2,       # bottom-centre
        "margin_v": style.get("margin_v", 40) if style else 40,
    }
    header = f"""[Script Info]
Title: VOXBRIDGE subtitles
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Vox,{st['font']},{st['size']},{st['primary']},&H000000FF,{st['outline']},&H80000000,0,0,0,0,100,100,0,0,{1 if st['bg'] else 3},{st['outline_width']},0,{st['align']},60,60,{st['margin_v']},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events = []
    for seg in segments:
        text = seg["text"].replace("\n", "\\N")
        events.append(f"Dialogue: 0,{_fmt_ass_time(seg['start'])},{_fmt_ass_time(seg['end'])},Vox,,0,0,0,,{text}")
    return header + "\n".join(events) + "\n"


def build_txt(segments: list[dict]) -> str:
    return "\n".join(seg["text"] for seg in segments) + "\n"


def build_json(segments: list[dict]) -> str:
    return json.dumps(segments, ensure_ascii=False, indent=2)


def build_bilingual(src_segments: list[dict], tgt_segments: list[dict], sep: str = "\n") -> list[dict]:
    """Stack original + translated text per cue, keeping source timing."""
    by_idx = {s["idx"]: s["text"] for s in tgt_segments}
    out = []
    for seg in src_segments:
        t = by_idx.get(seg["idx"], "")
        out.append({"idx": seg["idx"], "start": seg["start"], "end": seg["end"],
                    "text": f"{seg['text']}{sep}{t}" if t else seg["text"]})
    return out


BUILDERS = {"srt": build_srt, "vtt": build_vtt, "ass": build_ass,
            "txt": build_txt, "json": build_json}
