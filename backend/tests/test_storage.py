import pytest
from moto import mock_aws

from app import storage
from app.config import get_settings
from app.errors import AppError


def test_local_keys_cannot_escape():
    s = storage.get_storage()
    for bad in ("../x/y", "a/../../b", "/etc/passwd", "a", "a//b", "a/b\x00"):
        with pytest.raises(AppError):
            s.path(bad)


@mock_aws
def test_s3_round_trip(tmp_path, monkeypatch):
    import boto3

    env = get_settings()
    monkeypatch.setattr(env, "s3_bucket", "clips")
    monkeypatch.setattr(env, "s3_access_key_id", "k")
    monkeypatch.setattr(env, "s3_secret_access_key", "s")
    boto3.client("s3", region_name="us-east-1", aws_access_key_id="k", aws_secret_access_key="s").create_bucket(Bucket="clips")
    s = storage.S3Storage()
    s.check()
    f = tmp_path / "a.mp4"
    f.write_bytes(b"video")
    assert s.put_file(f, "projects/1/a.mp4", "video/mp4") == 5 and not f.exists()
    with s.local("projects/1/a.mp4") as p:
        assert p.read_bytes() == b"video"
    assert "X-Amz-Signature" in s.url("projects/1/a.mp4", "My clip.mp4")
    s.delete_prefix("projects/1")
    assert not s.exists("projects/1/a.mp4")
    with pytest.raises(AppError, match="no longer exists"), s.local("projects/1/a.mp4"):
        pass
