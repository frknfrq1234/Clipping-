import base64
import hashlib
import hmac
import json
import secrets
import time

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from cryptography.fernet import Fernet, InvalidToken

from .config import get_settings
from .errors import AppError

_ph = PasswordHasher()
# Verified against when the account does not exist, so response time does not reveal it.
_DUMMY_HASH = _ph.hash(secrets.token_hex(16))

COMMON_PASSWORDS = {"password", "password1", "password12", "password123", "1234567890", "0123456789", "qwertyuiop", "iloveyou12", "letmein123", "admin12345", "welcome123", "viralclip1"}


def hash_password(pw: str) -> str:
    return _ph.hash(pw)


def verify_password(pw: str, hashed: str | None) -> bool:
    try:
        return _ph.verify(hashed or _DUMMY_HASH, pw) and hashed is not None
    except (VerificationError, InvalidHashError):
        return False


def check_password_strength(pw: str, email: str = "") -> str:
    if len(pw) < 10:
        raise ValueError("Use at least 10 characters.")
    if len(pw) > 200:
        raise ValueError("Use at most 200 characters.")
    if pw.lower() in COMMON_PASSWORDS or len(set(pw)) < 5:
        raise ValueError("That password is too easy to guess.")
    if email and pw.lower() == email.lower():
        raise ValueError("Your password can't be your email address.")
    return pw


def new_token(prefix: str = "") -> str:
    return prefix + secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    # Tokens carry 256 bits of entropy, so a fast hash is enough.
    return hashlib.sha256(token.encode()).hexdigest()


def _fernet() -> Fernet:
    s = get_settings()
    key = s.encryption_key or base64.urlsafe_b64encode(hashlib.sha256(b"viralclip-credentials:" + s.secret_key.encode()).digest()).decode()
    return Fernet(key)


def encrypt(data: dict) -> str:
    return _fernet().encrypt(json.dumps(data).encode()).decode()


def decrypt(blob: str) -> dict:
    try:
        return json.loads(_fernet().decrypt(blob.encode()))
    except InvalidToken:
        raise AppError("credential_unreadable", "A saved credential can't be decrypted because the server's SECRET_KEY or ENCRYPTION_KEY changed. Enter it again in Settings.", 409) from None


def mask(secret: str) -> str:
    return f"{secret[:3]}…{secret[-4:]}" if len(secret) > 12 else "••••"


def sign_path(resource: str, ttl: int = 3600) -> str:
    exp = int(time.time()) + ttl
    sig = hmac.new(get_settings().secret_key.encode(), f"dl:{resource}:{exp}".encode(), hashlib.sha256).hexdigest()
    return f"exp={exp}&sig={sig}"


def verify_signature(resource: str, exp: int, sig: str) -> bool:
    want = hmac.new(get_settings().secret_key.encode(), f"dl:{resource}:{exp}".encode(), hashlib.sha256).hexdigest()
    return exp > time.time() and hmac.compare_digest(want, sig)
