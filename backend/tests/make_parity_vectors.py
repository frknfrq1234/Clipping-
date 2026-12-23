"""Writes parity_vectors.json: what the analyser returns for fixed input. The browser edition is a port of
this code in TypeScript, and both are tested against the file. Run it after changing the analyser:

    python -m tests.make_parity_vectors
"""

import json
import math
from pathlib import Path

from app.ai import moments, social
from app.media import reframe, style
from app.service import mark_keywords
from app.speech import subtitles, transcribe

FILE = Path(__file__).with_name("parity_vectors.json")
TALK = """Welcome back to the show, thank you for listening. Today we have a quick update about the schedule. Nobody tells you this about money. I lost $40,000 in one night, and I was afraid to tell my father. What would you do? I called him, and he laughed! He said the reason people fail is because they never ask for help. That was the best lesson I ever learned. Then we walked home and talked about the garden. The garden is quiet in the winter and the soil needs rest. How do you save your first thousand dollars? You save ten percent of every payment, before you spend anything. It is boring, but it works. Most people think saving is about discipline. It turns out that saving is about defaults. Please subscribe to the newsletter on the website. That's all for this week."""
HINDI = """नमस्ते दोस्तों, आज की कहानी मेरी माँ की है। क्या आप जानते हैं कि उन्होंने 20 साल तक मेहनत की? उन्होंने मेहनत से हमारा घर बनाया।"""
SRT = "1\n00:00:01,000 --> 00:00:03,500\n<i>Hello there</i>, it&#39;s me\n\n2\n00:00:04,000 --> 00:00:06,000 align:start\nTom &amp; Jerry ran\naway quickly\n\n3\n00:01:40,000 --> 00:01:42,000\ntoo late\n"


def timed(text: str, gap_every: int = 9) -> list[dict]:
    out, t = [], 0.4
    for i, w in enumerate(text.split()):
        d = 0.12 + 0.05 * len(w)
        out.append({"w": w, "s": round(t, 2), "e": round(t + d, 2)})
        t += d + (0.5 if i % gap_every == gap_every - 1 else 0.06)
    return out


def build() -> dict:
    out: dict = {"talks": [], "copy": [], "camera": []}
    for text, target in ((TALK, 15), (TALK, 30), (TALK, 60), (HINDI, 15)):
        words = timed(text)
        segs = transcribe.to_segments(words)
        dur = words[-1]["e"] + 2
        energy = [round(-24 + 7 * math.sin(i / 3), 1) for i in range(int(dur) + 1)]
        motion = [round(0.05 + 0.05 * math.cos(i / 5), 4) for i in range(int(dur) + 1)]
        found, _, _ = moments.detect([], segs, words, {"audio": energy, "motion": motion}, dur, target=target, want=5)
        out["talks"].append({"words": words, "segments": segs, "duration": dur, "audio": energy, "motion": motion, "target": target, "want": 5, "moments": [{k: v for k, v in m.items() if k != "provider"} for m in found], "marked": mark_keywords(words), "srt": subtitles.to_srt(words, 3, 20)})
    out["silent"] = {"duration": 63.4, "audio": [], "motion": [round(abs(math.sin(i / 9)), 4) for i in range(64)], "target": 15, "want": 3}
    s = out["silent"]
    s["moments"] = [{k: v for k, v in m.items() if k != "provider"} for m in moments.detect([], [], [], {"audio": s["audio"], "motion": s["motion"]}, s["duration"], target=s["target"], want=s["want"])[0]]
    for text, title in ((TALK, ""), (TALK, "My title"), (HINDI, ""), ("One short line.", "One short line"), ("", "Highlight at 0:10")):
        out["copy"].append({"text": text, "title": title, "out": social.builtin(text, title)})
    out["subtitles"] = {"srt": SRT, "duration": 90, "words": subtitles.parse(SRT.encode(), 90)}
    times = [round(i / 5, 3) for i in range(60)]
    raw = [None if i % 11 == 0 else round(0.3 + (0.3 if i > 20 else 0) + 0.01 * math.sin(i), 4) for i in range(60)]
    for crop in (0.316, 0.6):
        cuts = [i in (0, 40) and i > 0 for i in range(60)]
        out["camera"].append({"times": times, "raw": raw, "cuts": cuts, "crop": crop, "path": reframe._camera(times, raw, cuts, crop)})
    out["fonts"] = {k: round(style.em_scale(k), 4) for k in style.FONTS}
    out["style"] = style.ClipStyle().model_dump()
    return out


if __name__ == "__main__":
    FILE.write_text(json.dumps(build(), ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
