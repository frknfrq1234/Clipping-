"""File storage: local disk, or any S3-compatible bucket (AWS, R2, Supabase Storage, MinIO)."""

import re
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path

from .config import get_settings
from .errors import AppError

_KEY = re.compile(r"^[\w\-]+(/[\w\-.]+)+$")
MIN_FREE = 512 * 1024 * 1024


def disk_free(path: Path | None = None) -> int:
    return shutil.disk_usage(path or get_settings().data_dir).free


def require_disk(needed: int) -> None:
    if disk_free() - needed < MIN_FREE:
        raise AppError("insufficient_storage", "The server doesn't have enough free disk space for this. Delete old projects, or ask your administrator to add storage.", 507)


class LocalStorage:
    name = "local"

    def __init__(self, root: Path):
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def path(self, key: str) -> Path:
        if _KEY.fullmatch(key) and ".." not in key:
            p = (self.root / key).resolve()
            if p.is_relative_to(self.root):
                return p
        raise AppError("bad_key", "Invalid storage key.", 400)

    def put_file(self, src: Path, key: str, content_type: str = "") -> int:
        """Moves src into storage. Atomic, so readers never see half a file."""
        dst = self.path(key)
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_name(dst.name + ".part")
        shutil.move(src, tmp)
        tmp.replace(dst)
        return dst.stat().st_size

    @contextmanager
    def local(self, key: str) -> Iterator[Path]:
        p = self.path(key)
        if not p.exists():
            raise AppError("file_missing", "The stored file no longer exists.", 410)
        yield p

    def exists(self, key: str) -> bool:
        return self.path(key).exists()

    def delete_prefix(self, prefix: str) -> None:
        shutil.rmtree(self.path(prefix), ignore_errors=True)

    def delete(self, key: str | None) -> None:
        if key:
            self.path(key).unlink(missing_ok=True)

    def url(self, key: str, filename: str | None = None) -> str | None:
        return None

    def check(self) -> None:
        probe = self.root / ".write-test"
        probe.write_text("ok")
        probe.unlink()


class S3Storage:
    name = "s3"

    def __init__(self):
        import boto3
        from botocore.config import Config

        s = get_settings()
        self.bucket = s.s3_bucket
        self.cache = s.data_dir / "s3cache"
        self.cache.mkdir(parents=True, exist_ok=True)
        self.client = boto3.client(
            "s3",
            region_name=s.s3_region,
            endpoint_url=s.s3_endpoint_url or None,
            aws_access_key_id=s.s3_access_key_id or None,
            aws_secret_access_key=s.s3_secret_access_key or None,
            config=Config(retries={"max_attempts": 5, "mode": "standard"}, signature_version="s3v4", request_checksum_calculation="when_required", response_checksum_validation="when_required"),
        )

    def put_file(self, src: Path, key: str, content_type: str = "") -> int:
        size = src.stat().st_size
        self.client.upload_file(str(src), self.bucket, key, ExtraArgs={"ContentType": content_type} if content_type else None)
        src.unlink()
        return size

    @contextmanager
    def local(self, key: str) -> Iterator[Path]:
        from botocore.exceptions import ClientError

        with tempfile.TemporaryDirectory(dir=self.cache) as d:
            p = Path(d) / Path(key).name
            try:
                self.client.download_file(self.bucket, key, str(p))
            except ClientError as e:
                if e.response["Error"]["Code"] in ("404", "NoSuchKey"):
                    raise AppError("file_missing", "The stored file no longer exists.", 410) from e
                raise AppError("storage_error", "The storage service could not be reached.", 502, retryable=True) from e
            yield p

    def exists(self, key: str) -> bool:
        from botocore.exceptions import ClientError

        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
            return True
        except ClientError:
            return False

    def delete_prefix(self, prefix: str) -> None:
        for page in self.client.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix.rstrip("/") + "/"):
            # One by one: the bulk DeleteObjects call is not supported by every S3-compatible service.
            for obj in page.get("Contents", []):
                self.client.delete_object(Bucket=self.bucket, Key=obj["Key"])

    def delete(self, key: str | None) -> None:
        if key:
            self.client.delete_object(Bucket=self.bucket, Key=key)

    def url(self, key: str, filename: str | None = None) -> str | None:
        params = {"Bucket": self.bucket, "Key": key}
        if filename:
            params["ResponseContentDisposition"] = f'attachment; filename="{filename}"'
        return self.client.generate_presigned_url("get_object", Params=params, ExpiresIn=6 * 3600)

    def check(self) -> None:
        self.client.head_bucket(Bucket=self.bucket)


@lru_cache
def get_storage() -> LocalStorage | S3Storage:
    s = get_settings()
    return S3Storage() if s.storage_backend == "s3" else LocalStorage(s.data_dir / "storage")
