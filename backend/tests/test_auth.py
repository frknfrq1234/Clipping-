from conftest import PW, err, new_client
from fastapi.testclient import TestClient

from app.main import app


def test_first_account_is_admin_then_users(admin, client):
    assert admin.get("/api/auth/me").json()["role"] == "admin"
    assert client.get("/api/auth/me").json()["role"] == "user"


def test_register_validation(admin):
    c = TestClient(app, base_url="https://testserver")
    assert c.post("/api/auth/register", json={"email": "nope", "password": PW}).status_code == 422
    r = c.post("/api/auth/register", json={"email": "a@example.com", "password": "short"})
    assert r.status_code == 422 and "10 characters" in r.json()["error"]["message"]
    assert err(c.post("/api/auth/register", json={"email": "ADMIN@example.com", "password": PW})) == "email_taken"


def test_login_logout(client):
    c = TestClient(app, base_url="https://testserver")
    assert err(c.get("/api/auth/me")) == "not_signed_in"
    a = c.post("/api/auth/login", json={"email": "maker@example.com", "password": "wrong-password"})
    b = c.post("/api/auth/login", json={"email": "ghost@example.com", "password": "wrong-password"})
    assert a.status_code == b.status_code == 401 and a.json()["error"]["message"] == b.json()["error"]["message"]
    r = c.post("/api/auth/login", json={"email": " Maker@Example.com ", "password": PW})
    assert r.status_code == 200
    cookie = r.headers["set-cookie"]
    assert "HttpOnly" in cookie and "Secure" in cookie and "SameSite=Lax" in cookie
    assert c.post("/api/auth/logout").status_code == 204
    assert c.get("/api/auth/me").status_code == 401


def test_login_is_rate_limited(client):
    c = TestClient(app, base_url="https://testserver")
    codes = [c.post("/api/auth/login", json={"email": "maker@example.com", "password": "bad-password-1"}).status_code for _ in range(9)]
    assert codes[:8] == [401] * 8 and codes[8] == 429


def test_cross_site_writes_are_blocked(client):
    evil = {"origin": "https://evil.example", "sec-fetch-site": "cross-site"}
    assert err(client.patch("/api/auth/me", json={"name": "x"}, headers=evil)) == "bad_origin"
    assert client.patch("/api/auth/me", json={"name": "x"}, headers={"origin": "https://testserver"}).status_code == 200


def test_password_change_signs_out_other_devices(client):
    second = TestClient(app, base_url="https://testserver")
    second.post("/api/auth/login", json={"email": "maker@example.com", "password": PW})
    assert err(client.post("/api/auth/password", json={"current": "wrong", "new": "another-good-password"})) == "bad_password"
    assert client.post("/api/auth/password", json={"current": PW, "new": "another-good-password"}).status_code == 204
    assert client.get("/api/auth/me").status_code == 200
    assert second.get("/api/auth/me").status_code == 401


def test_reset_link_flow(admin, client):
    anon = TestClient(app, base_url="https://testserver")
    assert err(anon.post("/api/auth/forgot", json={"email": "maker@example.com"})) == "email_not_configured"
    uid = client.get("/api/auth/me").json()["id"]
    token = admin.post(f"/api/admin/users/{uid}/reset-link").json()["url"].split("#")[1]
    assert anon.post("/api/auth/reset", json={"token": token, "password": "brand-new-password"}).status_code == 204
    assert client.get("/api/auth/me").status_code == 401
    assert err(anon.post("/api/auth/reset", json={"token": token, "password": "brand-new-password"})) == "bad_reset_link"
    assert anon.post("/api/auth/login", json={"email": "maker@example.com", "password": "brand-new-password"}).status_code == 200


def test_registration_can_be_closed(admin):
    assert admin.put("/api/admin/settings", json={"registration_enabled": False}).status_code == 200
    c = TestClient(app, base_url="https://testserver")
    assert err(c.post("/api/auth/register", json={"email": "late@example.com", "password": PW})) == "registration_closed"


def test_disabled_account_loses_access(admin, client):
    uid = client.get("/api/auth/me").json()["id"]
    admin.patch(f"/api/admin/users/{uid}", json={"is_active": False})
    assert client.get("/api/auth/me").status_code == 401


def test_admin_area_is_closed_to_users(client):
    for path in ("overview", "users", "jobs", "logs", "settings", "health", "integrations"):
        assert err(client.get(f"/api/admin/{path}")) == "admin_only"
    assert new_client("x@example.com").put("/api/admin/settings", json={}).status_code == 403


def test_last_admin_is_protected(admin):
    me = admin.get("/api/auth/me").json()["id"]
    assert err(admin.patch(f"/api/admin/users/{me}", json={"role": "user"})) == "last_admin"
