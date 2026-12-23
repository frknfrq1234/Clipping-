"""The built-in analyser: finds strong passages with measurable signals, no external AI.

It is used when no AI provider is configured or when the user picks it, and its results are always
labelled as such in the interface. Every reason it gives is a fact about the passage it measured.
"""

import re
import statistics
from collections import Counter

HOOKS = re.compile(
    r"\b(here'?s (the thing|why|how|what)|here is (the thing|why|how|what)|nobody (tells|talks|knows)|no one (tells|talks|knows)|the (truth|secret|problem|biggest|worst|best|reason|key)|let me tell you|what if|imagine|did you know|have you ever|i (almost|nearly|never|lost|quit|made)|this is (why|how|what)|stop |never |the one thing|turns out|you won'?t believe|most people|everyone thinks|i was wrong)\b",
    re.I,
)
LEX = {
    "surprising": re.compile(r"\b(shock\w*|surpris\w*|unbelievable|crazy|insane|incredible|unexpected\w*|secret\w*|turns out|actually|suddenly|weird|strange|mind[- ]?blow\w*|wow|no way)\b", re.I),
    "emotional": re.compile(r"\b(cr(y|ied|ying)|tears?|love\w*|hate\w*|afraid|fear\w*|scared|died|death|heartbr\w*|proud|grateful|ashamed|lonely|hurt\w*|regret\w*|mother|father|mom|dad|family)\b", re.I),
    "funny": re.compile(r"\b(laugh\w*|haha\w*|joke\w*|funny|hilarious|ridiculous|lol|stupid)\b|\[laughter\]", re.I),
    "story": re.compile(r"\b(story|one day|years? ago|when i was|i remember|the night|that day|then (he|she|they|i)|he told me|she told me|and then)\b", re.I),
    "insight": re.compile(r"\b(because|the reason|mistake\w*|lesson\w*|learn(ed|t)?|important\w*|should|must|need to|the key|strategy|tips?|steps?|habit\w*|how to)\b", re.I),
}
NUMBERS = re.compile(r"[$€£₹]\s?\d|\b\d[\d,.]*\s?%?|\b(hundred|thousand|million|billion|percent|lakh|crore)\b", re.I)
DULL = re.compile(r"\b(welcome back|thank you for (listening|watching)|subscribe|newsletter|schedule|website|settings page|show notes|next episode|sponsor\w*|as usual|quick update|housekeeping|that is all|that's all)\b", re.I)
LABEL = {"surprising": "Surprising", "emotional": "Emotional", "funny": "Funny", "story": "Story", "insight": "Key insight", "question": "Question & answer", "hook": "Strong hook", "energy": "High energy", "visual": "Visual action"}
STOP = set(
    "the a an and or but if then so of to in on at for with from by is are was were be been being it its this that these those i you he she we they me him her us them my your his our their as not no do does did have has had will would can could should just about what who which when where why how there here all any some more most very really also than too into out up down over again one two because get got go going like know think say said tell told thing things people make made even still only every never first happened happen anything something everything nothing someone anyone everyone want wanted need needed ever told same much many well back come came take took start started today year years week month feel last next right around while been being before away built build find found today".split()
)


# Devanagari vowel signs are not "word" characters to Python's re, so they are listed; otherwise Hindi words fall apart.
_LETTER = r"(?:[^\W_]|[\u0900-\u0963\u0971-\u097f])"
_TOKEN = re.compile(rf"{_LETTER}+(?:['’]{_LETTER}+)?")


def tokens(text: str) -> list[str]:
    return _TOKEN.findall(text.lower())


def keywords(text: str, n: int = 6) -> list[str]:
    c = Counter(t for t in tokens(text) if len(t) > 3 and t not in STOP and not t.isdigit())
    return [w for w, _ in sorted(c.items(), key=lambda kv: (-kv[1], -len(kv[0])))[:n]]


def score_window(segs: list[dict], energy: list[float], motion: list[float], base: tuple[float, float]) -> tuple[int, str, str]:
    """(score 0-100, category, reason) for a run of consecutive sentences."""
    text = " ".join(s["text"] for s in segs)
    # "Opens with" has to be true of what a viewer hears first, not of a line buried in a long sentence.
    opening = " ".join(text.split()[:12])
    n = max(1, len(tokens(text)))
    facts: list[tuple[float, str, str]] = []

    if m := HOOKS.search(opening):
        facts.append((17, "hook", f"opens with a hook (“{m.group(0).strip()}”)"))
    elif "?" in segs[0]["text"]:
        facts.append((13, "question", "opens with a question"))
    elif m := HOOKS.search(text):
        facts.append((6, "hook", f"has a hook line further in (“{m.group(0).strip()}”)"))
    qa = any("?" in a["text"] and "?" not in b["text"] for a, b in zip(segs, segs[1:], strict=False))
    if qa:
        facts.append((8, "question", "asks a question and answers it"))
    for cat, rx in LEX.items():
        hits = {m.group(0).lower() for m in rx.finditer(text)}
        if hits:
            facts.append((min(15.0, 5 * len(hits) + 100 * len(hits) / n), cat, f"{LABEL[cat].lower()} language ({', '.join(sorted(hits)[:3])})"))
    nums = NUMBERS.findall(text)
    if nums:
        facts.append((min(9.0, 3.0 * len(nums)), "insight", f"{len(nums)} concrete number{'s' if len(nums) > 1 else ''}"))
    if len(segs) > 1 and sum("!" in s["text"] for s in segs):
        facts.append((4, "surprising", "exclamations"))

    a, b = int(segs[0]["s"]), int(segs[-1]["e"]) + 1
    mean, sd = base
    if energy[a:b]:
        z = (statistics.fmean(sorted(energy[a:b])[-max(1, (b - a) // 3) :]) - mean) / sd
        if z > 0.6:
            facts.append((min(12.0, z * 6), "energy", f"voice is {(z * sd):.0f} dB above the video's average"))
    if motion[a:b] and max(motion[a:b]) > 0.08:
        facts.append((4, "visual", "strong on-screen change"))
    dull = {m.group(0).lower() for m in DULL.finditer(text)}
    score = 30 + sum(f[0] for f in facts) - 14 * len(dull)
    if tokens(segs[0]["text"])[:1] in (["and"], ["but"], ["so"], ["because"], ["which"]):
        score -= 5  # starts mid-thought
    facts.sort(key=lambda f: -f[0])
    category = LABEL[facts[0][1]] if facts else "Highlight"
    reason = "; ".join(f[2] for f in facts[:4]) or "steady speech with no standout signal"
    if dull:
        reason += f"; marked down for routine talk (“{sorted(dull)[0]}”)"
    return int(max(1, min(97, score))), category, reason[0].upper() + reason[1:] + "."


def find(segments: list[dict], signals: dict, target: float, duration: float) -> list[dict]:
    energy, motion = signals.get("audio") or [], signals.get("motion") or []
    voiced = [e for e in energy if e > -50] or [-30.0]
    base = (statistics.fmean(voiced), max(1.5, statistics.pstdev(voiced)))
    out = []
    if not segments:
        return _activity_only(energy, motion, target, duration)
    for i in range(len(segments)):
        run: list[dict] = []
        best = None
        for seg in segments[i:]:
            if seg["e"] - segments[i]["s"] > target:
                break
            run.append(seg)
            if run[-1]["e"] - run[0]["s"] >= min(target * 0.45, duration * 0.5):
                s, cat, why = score_window(run, energy, motion, base)
                # Between equal scores, prefer the fuller clip.
                rank = s + 6 * (run[-1]["e"] - run[0]["s"]) / target
                if best is None or rank > best[0]:
                    best = (rank, s, cat, why, len(run))
        if not run:  # a single sentence longer than the target
            run = [segments[i]]
        if best is None:
            s, cat, why = score_window(run, energy, motion, base)
            best = (s, s, cat, why, len(run))
        _, s, cat, why, k = best
        sel = segments[i : i + k]
        out.append({"start": sel[0]["s"], "end": min(sel[-1]["e"], sel[0]["s"] + target), "score": s, "category": cat, "reason": why, "title": title_from(sel), "hook": hook_from(sel)})
    return out


def _activity_only(energy, motion, target, duration) -> list[dict]:
    """No speech: rank windows by loudness and visual change."""
    n = int(duration)
    t = int(min(target, duration))
    if n < 1:
        return []
    m = motion + [0.0] * (n - len(motion))
    e = [max(0.0, (x + 60) / 60) for x in energy] + [0.0] * (n - len(energy))
    peak_m, peak_e = max(m) or 1, max(e) or 1
    out = []
    for a in range(0, max(1, n - t + 1), max(1, t // 4)):
        mv, ev = statistics.fmean(m[a : a + t]) / peak_m, statistics.fmean(e[a : a + t]) / peak_e
        out.append({"start": float(a), "end": float(min(duration, a + t)), "score": int(20 + 35 * mv + 25 * ev), "category": "Visual action", "reason": f"No speech here. Picked on activity: movement {mv:.0%}{f' and loudness {ev:.0%}' if any(e) else ''} of this video's peak.", "title": f"Highlight at {a // 60}:{a % 60:02d}", "hook": ""})
    return out


def _trim(text: str, limit: int) -> str:
    text = text.strip().rstrip(".,;:")
    if len(text) <= limit:
        return text
    return text[:limit].rsplit(" ", 1)[0].rstrip(".,;:") + "…"


def _best_line(segs: list[dict]) -> str:
    def rate(t):
        return (3 if HOOKS.search(t) else 0) + (2 if NUMBERS.search(t) else 0) + (2 if "?" in t else 0) + sum(1 for rx in LEX.values() if rx.search(t)) - (3 if len(t) < 14 else 0) - max(0, len(t) - 90) / 20

    return max((s["text"] for s in segs), key=rate)


def _early(segs: list[dict]) -> list[dict]:
    """The part a title should describe: sentences that begin in the first half of the clip."""
    if len(segs) < 3 or "s" not in segs[0]:
        return segs
    mid = (segs[0]["s"] + segs[-1]["e"]) / 2
    return [s for s in segs if s["s"] < mid]


def title_from(segs: list[dict]) -> str:
    return _trim(_best_line(_early(segs)), 80)


def hook_from(segs: list[dict]) -> str:
    first = segs[0]["text"]
    return _trim(first if len(first) >= 12 and (HOOKS.search(first) or "?" in first) else _best_line(_early(segs)), 60)
