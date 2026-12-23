"""Rows for tests that don't need a real video."""

from sqlalchemy import select

from app import service
from app.models import Project, Transcript, User, new_id
from app.speech.transcribe import to_segments
from app.storage import get_storage

STORY = (
    "Welcome back to the show everyone. Why do most people never save any money at all? Because nobody ever told them the truth about it. "
    "I lost forty thousand dollars in one single year and it nearly destroyed my family. My father called me that night and said something I will never forget. "
    "He told me that money is just a tool, but time is the only thing you can never earn back. That changed everything for me. "
    "The biggest mistake people make is waiting until they feel ready. You will never feel ready. Start with ten dollars today."
)


def words(text=STORY, start=0.5, rate=0.36):
    out, t = [], start
    for w in text.split():
        out.append({"w": w, "s": round(t, 2), "e": round(t + rate * 0.85, 2)})
        t += rate + (0.5 if w[-1] in ".?!" else 0)
    return out


def user_id(db, email="maker@example.com"):
    return db.scalar(select(User.id).where(User.email == email))


def project(db, email="maker@example.com", **kw) -> Project:
    pid = new_id()
    base = dict(id=pid, user_id=user_id(db, email), title="Money talk", source_type="upload", status="ready", transcript_status="ready", duration=60.0, media={"width": 1920, "height": 1080, "has_audio": True, "fps": 30, "duration": 60.0}, source_key=f"projects/{pid}/source.mp4", steps_done=[], options={})
    p = Project(**{**base, **kw})
    db.add(p)
    db.flush()
    ws = words()
    db.add(Transcript(project_id=pid, words=ws, segments=to_segments(ws), engine="test", language="en"))
    db.commit()
    return p


def exported_clip(db, p, start=5.0, end=25.0):
    c = service.create_clip(db, p, start=start, end=end, title="A clip")
    key = f"projects/{p.id}/clips/{c.id}.mp4"
    f = get_storage().root / "tmpfile"
    f.write_bytes(b"0123456789" * 100)
    get_storage().put_file(f, key)
    c.output_key, c.status, c.size_bytes = key, "ready", 1000
    c.rendered_hash = service.spec_hash(c.start, c.end, c.words, c.style)
    c.output_meta = {"width": 1080, "height": 1920, "duration": end - start}
    db.commit()
    return c
