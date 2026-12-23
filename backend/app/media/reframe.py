"""Subject tracking: decides where the vertical crop should look at each moment.

Faces are found with YuNet on the low-resolution proxy. The camera holds still until the subject
moves meaningfully, then eases over, and jumps at hard cuts, the way a human operator would.
"""

import logging
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np

from ..config import ASSETS_DIR
from .ffmpeg import Cancelled

log = logging.getLogger("viralclip.reframe")
MODEL = ASSETS_DIR / "models" / "face_detection_yunet_2023mar.onnx"
SAMPLE_FPS = 5
_lock = threading.Lock()


@lru_cache
def _detector():
    import cv2

    return cv2.FaceDetectorYN.create(str(MODEL), "", (320, 320), 0.7, 0.3, 50)


def track(proxy: Path, start: float, end: float, crop_frac: float, cancel: threading.Event | None = None) -> dict:
    """Returns {"method": "face"|"motion"|"center", "path": [[t, x], ...], "coverage": 0..1}.

    x is the centre of interest as a fraction of frame width; t is seconds from ``start``.
    crop_frac is the crop width as a fraction of the frame width.
    """
    import cv2

    cap = cv2.VideoCapture(str(proxy))
    if not cap.isOpened():
        return {"method": "center", "path": [[0, 0.5]], "coverage": 0}
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    scale = min(1.0, 480 / max(w, h))
    size = (max(16, int(w * scale)), max(16, int(h * scale)))
    step = max(1, round(fps / SAMPLE_FPS))

    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    times, faces, motion, cuts = [], [], [], []
    prev_gray = sampled_gray = None
    target: float | None = None
    i = 0
    try:
        while True:
            if cancel and cancel.is_set():
                raise Cancelled
            ok, frame = cap.read()
            t = i / fps
            if not ok or t > end - start:
                break
            i += 1
            # Every frame gets a cheap cut check, so a jump lands on the exact frame of the cut.
            gray = cv2.cvtColor(cv2.resize(frame, (96, 54), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY).astype(np.int16)
            cut = prev_gray is not None and float(np.abs(gray - prev_gray).mean()) > 28
            prev_gray = gray
            if (i - 1) % step and not cut:
                continue
            small = cv2.resize(frame, size)
            mx = None
            if sampled_gray is not None and not cut:
                diff = np.abs(gray - sampled_gray)
                col = diff.sum(axis=0).astype(float)
                if diff.mean() > 1.2:
                    mx = float((col * (np.arange(96) + 0.5)).sum() / col.sum() / 96)
            sampled_gray = gray
            with _lock:  # the detector keeps per-call state
                det = _detector()
                det.setInputSize(size)
                found = det.detect(small)[1]
            if cut:
                target = None
            cx = None
            if found is not None:
                # Prominence = size x confidence, with a bonus for whoever we were already on.
                def prominence(f, target=target):
                    c = (f[0] + f[2] / 2) / size[0]
                    stay = 1.6 if target is not None and abs(c - target) < 0.12 else 1.0
                    return f[2] * f[3] * f[14] * stay

                best = max(found, key=prominence)
                cx = float(np.clip((best[0] + best[2] / 2) / size[0], 0, 1))
                target = cx
            times.append(t)
            faces.append(cx)
            motion.append(mx)
            cuts.append(cut)
    finally:
        cap.release()

    if not times:
        return {"method": "center", "path": [[0, 0.5]], "coverage": 0}
    coverage = sum(f is not None for f in faces) / len(faces)
    if coverage >= 0.15:
        method, raw = "face", faces
    elif sum(m is not None for m in motion) / len(motion) >= 0.3:
        # Motion is noisy, so average it heavily.
        method, raw = "motion", _rolling(motion, SAMPLE_FPS * 2)
    else:
        return {"method": "center", "path": [[0, 0.5]], "coverage": round(coverage, 2)}
    return {"method": method, "path": _camera(times, raw, cuts, crop_frac), "coverage": round(coverage, 2)}


def _rolling(vals, k):
    out = []
    for i in range(len(vals)):
        win = [v for v in vals[max(0, i - k) : i + k + 1] if v is not None]
        out.append(float(np.median(win)) if win else None)
    return out


def _camera(times, raw, cuts, crop_frac) -> list[list[float]]:
    path: list[list[float]] = []
    bounds = [0, *[i for i, c in enumerate(cuts) if c], len(times)]
    last_x = 0.5
    for a, b in zip(bounds, bounds[1:], strict=False):
        if a >= b:
            continue
        shot = _rolling(raw[a:b], 2)
        known = [v for v in shot if v is not None]
        cam = float(np.median(known[: SAMPLE_FPS * 2])) if known else last_x if a == 0 else 0.5
        dead = max(0.03, crop_frac * 0.18)
        moving = False
        pts = [[round(times[a], 3), cam]]
        for i in range(1, b - a):
            x = shot[i]
            if x is not None:
                if abs(x - cam) > dead:
                    moving = True
                if moving:
                    cam += (x - cam) * 0.28
                    moving = abs(x - cam) > dead * 0.25
            pts.append([round(times[a + i], 3), cam])
        path += _simplify(pts)
        last_x = cam
    lo, hi = crop_frac / 2, 1 - crop_frac / 2
    return [[t, round(min(max(x, lo), hi) if lo < hi else 0.5, 4)] for t, x in path]


def _simplify(pts, eps=0.002):
    """Drop points that lie on a straight line between their neighbours."""
    if len(pts) < 3:
        return pts
    out = [pts[0]]
    for i in range(1, len(pts) - 1):
        (t0, x0), (t1, x1), (t2, x2) = out[-1], pts[i], pts[i + 1]
        if abs(x0 + (x2 - x0) * (t1 - t0) / max(t2 - t0, 1e-6) - x1) > eps or abs(x2 - x1) > eps:
            out.append(pts[i])
    return [*out, pts[-1]]


def sample(path: list[list[float]], t: float) -> float:
    if t <= path[0][0]:
        return path[0][1]
    for (t0, x0), (t1, x1) in zip(path, path[1:], strict=False):
        if t0 <= t < t1:
            if t1 - t0 <= 1.5 / SAMPLE_FPS and abs(x1 - x0) > 0.1:
                return x0  # a cut: jump, don't slide
            return x0 + (x1 - x0) * (t - t0) / (t1 - t0)
    return path[-1][1]
