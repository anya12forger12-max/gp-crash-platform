"""Tests for the landing page.

Run: python3 -m pytest apps/landing/test -q
"""

from __future__ import annotations

import base64
import hashlib
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from release import Release, ReleaseCache, describe_apk, human_size, sha256_file  # noqa: E402
from server import create_app, normalise_ref, security_headers, theme_bootstrap_csp_hash  # noqa: E402

BADGING = (
    "package: name='com.gp.crash' versionCode='7' versionName='1.2.3'\n"
    "sdkVersion:'26'\n"
    "targetSdkVersion:'34'\n"
)


@pytest.fixture()
def fake_apk(tmp_path: Path) -> Path:
    apk = tmp_path / "app-release.apk"
    apk.write_bytes(b"PK\x03\x04" + b"pretend-this-is-an-apk" * 1000)
    return apk


@pytest.fixture()
def client(fake_apk: Path):
    app = create_app(apk=fake_apk)
    app.config.update(TESTING=True)
    return app.test_client()


class TestHumanSize:
    def test_bytes_kb_and_mb(self):
        assert human_size(512) == "512 B"
        assert human_size(3 * 1024) == "3 KB"
        assert human_size(3177658) == "3.03 MB"

    def test_is_monotonic(self):
        sizes = [human_size(n) for n in (1, 1023, 1024, 1024 * 1024, 5 * 1024 * 1024)]
        assert len(set(sizes)) == len(sizes)


class TestDescribeApk:
    def test_hash_matches_the_file_on_disk(self, fake_apk: Path):
        release = describe_apk(fake_apk)
        assert release.sha256 == sha256_file(fake_apk)
        assert release.size_bytes == fake_apk.stat().st_size
        assert len(release.sha256) == 64

    def test_parses_version_and_sdk_from_badging(self, fake_apk: Path):
        release = describe_apk(fake_apk, BADGING)
        assert release.version_name == "1.2.3"
        assert release.version_code == 7
        assert release.min_sdk == 26
        assert release.target_sdk == 34

    def test_survives_missing_aapt_output(self, fake_apk: Path):
        # aapt may be absent; the page must still serve the file
        release = describe_apk(fake_apk, "")
        assert release.sha256 == sha256_file(fake_apk)
        assert release.min_sdk is None

    def test_raises_when_apk_missing(self, tmp_path: Path):
        with pytest.raises(FileNotFoundError):
            describe_apk(tmp_path / "nope.apk")


class TestReleaseCache:
    def test_reuses_until_the_file_changes(self, fake_apk: Path):
        cache = ReleaseCache(fake_apk)
        first = cache.get()
        assert cache.get() is first  # cached

        # a rebuild invalidates the entry, so a new APK can never be described
        # with the previous build's checksum
        fake_apk.write_bytes(fake_apk.read_bytes() + b"rebuilt")
        second = cache.get()
        assert second is not first
        assert second.sha256 != first.sha256

    def test_verify_compares_case_insensitively(self, fake_apk: Path):
        cache = ReleaseCache(fake_apk)
        actual = cache.get().sha256
        assert cache.verify(actual)
        assert cache.verify(actual.upper())
        assert not cache.verify("deadbeef")


class TestReferralNormalisation:
    @pytest.mark.parametrize("raw,expected", [
        ("alice", "ALICE"),
        ("ALICE", "ALICE"),
        (" a1b2 ", "A1B2"),
        ("abc", None),          # too short
        ("has space!", None),   # illegal characters
        ("x" * 40, "X" * 24),   # truncated to the max length
        (None, None),
        ("", None),
    ])
    def test_validation(self, raw, expected):
        assert normalise_ref(raw) == expected


class TestRoutes:
    def test_index_renders(self, client):
        res = client.get("/")
        assert res.status_code == 200
        assert b"GP" in res.data
        assert b"Download APK" in res.data

    def test_healthz(self, client):
        assert client.get("/healthz").get_json()["status"] == "ok"

    def test_release_json_reflects_the_real_file(self, client, fake_apk: Path):
        body = client.get("/api/release.json").get_json()
        assert body["sha256"] == sha256_file(fake_apk)
        assert body["size_bytes"] == fake_apk.stat().st_size
        assert body["size_human"] == human_size(fake_apk.stat().st_size)

    def test_download_sets_apk_content_type_and_length(self, client, fake_apk: Path):
        res = client.get("/download/app-release.apk")
        assert res.status_code == 200
        assert res.headers["Content-Type"] == "application/vnd.android.package-archive"
        assert int(res.headers["Content-Length"]) == fake_apk.stat().st_size
        assert "attachment" in res.headers["Content-Disposition"]

    def test_download_supports_range_requests(self, client, fake_apk: Path):
        # mobile downloads drop mid-transfer; a resumable range keeps the user
        # from re-fetching the whole file
        res = client.get("/download/app-release.apk", headers={"Range": "bytes=0-99"})
        assert res.status_code == 206
        assert res.headers["Content-Range"] == f"bytes 0-99/{fake_apk.stat().st_size}"
        assert len(res.data) == 100
        assert res.data == fake_apk.read_bytes()[:100]

    def test_suffix_range(self, client, fake_apk: Path):
        res = client.get("/download/app-release.apk", headers={"Range": "bytes=-50"})
        assert res.status_code == 206
        assert len(res.data) == 50

    def test_out_of_range_returns_416(self, client, fake_apk: Path):
        res = client.get("/download/app-release.apk", headers={"Range": "bytes=999999999-"})
        assert res.status_code == 416

    def test_referral_query_is_rendered_and_cookied(self, client):
        res = client.get("/?ref=alice")
        assert res.status_code == 200
        assert b"ALICE" in res.data
        assert "gp_ref=ALICE" in res.headers.get("Set-Cookie", "")

    def test_invalid_referral_is_ignored(self, client):
        # the payload itself must never be reflected; note the page legitimately
        # contains its own <script src=...> tags, so assert on the payload only
        res = client.get("/?ref=%3Cscript%3Ealert(1)%3C%2Fscript%3E")
        assert res.status_code == 200
        assert b"alert(1)" not in res.data
        assert b"ref-banner" not in res.data

    def test_short_referral_link_redirects(self, client):
        res = client.get("/r/ALICE")
        assert res.status_code == 302
        assert res.headers["Location"] == "/?ref=ALICE"

    def test_short_link_rejects_bad_code(self, client):
        assert client.get("/r/xx").status_code == 400

    def test_missing_apk_reports_503_not_a_wrong_hash(self, tmp_path: Path):
        app = create_app(apk=tmp_path / "missing.apk")
        client = app.test_client()
        assert client.get("/api/release.json").status_code == 503
        assert client.get("/download/app-release.apk").status_code == 404


class TestSecurityHeaders:
    def test_every_response_gets_a_restrictive_csp(self, client):
        res = client.get("/")
        csp = res.headers["Content-Security-Policy"]
        assert "default-src 'self'" in csp
        assert "frame-ancestors 'none'" in csp
        assert "object-src 'none'" in csp
        assert "base-uri 'none'" in csp
        assert "connect-src 'self'" in csp
        assert "unsafe-inline" not in csp.split("script-src")[1].split(";")[0]

    def test_only_the_hashed_inline_bootstrap_may_run(self):
        csp = security_headers()["Content-Security-Policy"]
        assert f"'{theme_bootstrap_csp_hash()}'" in csp
        # The hash tracks the template, not a hardcoded string.
        html = (Path(__file__).resolve().parents[1] / "templates" / "index.html").read_text()
        script = re.search(r'<script id="theme-bootstrap">([\s\S]*?)</script>', html).group(1)
        expected = "sha256-" + base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
        assert theme_bootstrap_csp_hash() == expected

    def test_referral_pages_are_not_cached_or_used_as_referrer(self, client):
        res = client.get("/?ref=alice")
        assert res.headers["Referrer-Policy"] == "no-referrer"
        assert res.headers["Cache-Control"] == "no-store"
        assert res.headers["X-Frame-Options"] == "DENY"
        assert res.headers["X-Content-Type-Options"] == "nosniff"

    def test_apk_download_keeps_its_own_cache_header(self, client):
        res = client.get("/download/app-release.apk")
        assert res.headers["Cache-Control"] == "no-cache"
        assert res.headers["Content-Security-Policy"]
