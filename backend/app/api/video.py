"""AI-assisted business video plans."""

from fastapi import APIRouter

from ..ai import video as video_generator
from ..ai.video import VideoRequest
from .deps import DB, CurrentUser, limiter

router = APIRouter(prefix="/api", tags=["video generator"])


@router.post("/video/plan")
def create_plan(body: VideoRequest, db: DB, user: CurrentUser):
    """Return an editable script and storyboard; no video is rendered or published."""
    limiter.check(f"video-plan:{user.id}", 20, 3600, "video plans")
    return video_generator.create(db, user, body)
