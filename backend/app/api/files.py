import re
import unicodedata

from fastapi.responses import FileResponse, RedirectResponse

from ..errors import NotFound
from ..storage import get_storage

CACHE = {"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff"}


def safe_filename(title: str, ext: str) -> str:
    base = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()
    return (re.sub(r"[^\w\- ]+", "", base).strip()[:80] or "clip") + ext


def serve(key: str | None, media_type: str, filename: str | None = None):
    store = get_storage()
    if not key or not (store.name == "s3" or store.exists(key)):
        raise NotFound("File")
    if url := store.url(key, filename):
        return RedirectResponse(url, 307, headers={"Cache-Control": "private, max-age=600"})
    return FileResponse(store.path(key), media_type=media_type, filename=filename, headers=CACHE)
