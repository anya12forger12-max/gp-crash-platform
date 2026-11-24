"""Landing page + APK download bridge.

Phase 9 of docs/OPENCODE_MASTER_APK_PROMPT.md: a standalone page that offers the
APK, shows its SHA-256 and size so users can verify it, explains sideloading, and
captures referral codes into the installed app.

Run:  python3 server.py serve --apk ../../dist-artifacts/GP-Crash-1.0.0-release.apk
Check: python3 server.py verify --apk <path> --sha256 <hash>
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import os
import re
import subprocess
import sys
from pathlib import Path

from flask import Flask, Response, jsonify, make_response, render_template, request

from release import ReleaseCache, describe_apk, human_size

HERE = Path(__file__).resolve().parent
DEFAULT_APK = HERE.parent.parent / "dist-artifacts" / "GP-Crash-1.0.0-release.apk"

# A referral code is what the app shows players; keep it tight so a hostile
# ?ref= cannot inject anything odd into clipboard text or a custom-scheme URL.
REF_PATTERN = re.compile(r"^[A-Z0-9_-]{4,24}$")
MAX_REF = 24

# Custom scheme from apps/mobile (AndroidManifest intent-filter: app://r/<code>)
APP_SCHEME = "app://r/"


def theme_bootstrap_csp_hash() -> str:
    """Hash the one inline script the landing page needs before first paint.

    A hash rather than a nonce keeps the template static (and cacheable): an
    injected script has different bytes, so it cannot match. Computed from the
    template so editing the bootstrap cannot leave a stale policy behind.
    """
    html = (HERE / "templates" / "index.html").read_text(encoding="utf-8")
    match = re.search(r'<script id="theme-bootstrap">([\s\S]*?)</script>', html)
    if not match:
        raise RuntimeError("templates/index.html is missing the theme bootstrap script")
    digest = hashlib.sha256(match.group(1).encode("utf-8")).digest()
    return "sha256-" + base64.b64encode(digest).decode("ascii")


def security_headers() -> dict[str, str]:
    """Headers for every landing response, including the APK download itself."""
    return {
        "Content-Security-Policy": "; ".join(
            [
                "default-src 'self'",
                f"script-src 'self' '{theme_bootstrap_csp_hash()}'",
                # React-free page, but the copy buttons set inline styles via JS.
                "style-src 'self' 'unsafe-inline'",
                "img-src 'self' data:",
                "font-src 'self' data:",
                "connect-src 'self'",
                "form-action 'none'",
                "object-src 'none'",
                "base-uri 'none'",
                "frame-ancestors 'none'",
            ]
        ),
        # A ?ref= code and the download page must not be cached or leaked via
        # the Referer header to the CDN/other origins.
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Permissions-Policy": "geolocation=(), camera=(), microphone=(), payment=()",
    }


def aapt_badging(apk: Path, sdk_root: str | None = None) -> str:
    """Best-effort `aapt dump badging`, used only to enrich the page copy."""
    sdk_root = sdk_root or os.environ.get("ANDROID_SDK_ROOT") or os.environ.get("ANDROID_HOME")
    if not sdk_root:
        return ""
    build_tools = Path(sdk_root) / "build-tools"
    if not build_tools.is_dir():
        return ""
    for version in sorted(build_tools.iterdir(), reverse=True):
        aapt = version / "aapt"
        if aapt.is_file():
            try:
                return subprocess.run(
                    [str(aapt), "dump", "badging", str(apk)],
                    capture_output=True, text=True, timeout=30, check=False,
                ).stdout
            except (OSError, subprocess.SubprocessError):
                return ""
    return ""


def normalise_ref(raw: str | None) -> str | None:
    """Uppercase and validate a referral code, or return None."""
    if not raw:
        return None
    code = raw.strip().upper()[:MAX_REF]
    return code if REF_PATTERN.match(code) else None


def create_app(apk: Path | None = None, sdk_root: str | None = None) -> Flask:
    app = Flask(__name__, static_folder="static", template_folder="templates")
    apk_path = Path(apk or DEFAULT_APK).resolve()
    cache = ReleaseCache(apk_path, aapt_badging(apk_path, sdk_root))
    headers = security_headers()

    @app.after_request
    def apply_security_headers(response):
        for name, value in headers.items():
            response.headers.setdefault(name, value)
        # The download endpoint sets its own Cache-Control (no-cache); HTML
        # pages carry a referral code and must not be stored by a shared cache.
        if response.mimetype == "text/html":
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/api/release.json")
    def release_json():
        """Drives the download card. 503 while no APK has been built yet."""
        if not apk_path.is_file():
            return jsonify({"error": "no_release", "message": "APK has not been built yet."}), 503
        return jsonify(cache.get().to_dict())

    @app.get("/download/app-release.apk")
    def download_apk():
        """Serve the APK with correct headers and resumable range support."""
        if not apk_path.is_file():
            return make_response("APK not built yet", 404)

        size = apk_path.stat().st_size
        name = apk_path.name
        common = {
            "Content-Type": "application/vnd.android.package-archive",
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
            # the page links by a stable path; expose the real name for downloads
            "Content-Disposition": f'attachment; filename="{name}"',
        }

        # Range support matters on mobile: a dropped connection mid-download is
        # the normal case, and re-fetching 3 MB from zero is the difference
        # between a user completing the install and giving up.
        range_header = request.headers.get("Range", "")
        if match := re.match(r"bytes=(\d*)-(\d*)", range_header):
            start_raw, end_raw = match.groups()
            if start_raw:
                start = int(start_raw)
                end = int(end_raw) if end_raw else size - 1
            else:  # suffix range: bytes=-500
                length = int(end_raw or 0)
                start, end = max(0, size - length), size - 1
            if start >= size or start > end:
                return make_response("", 416, {**common, "Content-Range": f"bytes */{size}"})
            end = min(end, size - 1)
            length = end - start + 1
            with apk_path.open("rb") as handle:
                handle.seek(start)
                chunk = handle.read(length)
            return Response(
                chunk, status=206,
                headers={**common, "Content-Range": f"bytes {start}-{end}/{size}", "Content-Length": str(length)},
            )

        with apk_path.open("rb") as handle:
            body = handle.read()
        return Response(body, headers={**common, "Content-Length": str(size)})

    @app.get("/r/<code>")
    def referral_landing(code: str):
        """Short link: /r/ALICE -> landing page carrying the referral code."""
        if not normalise_ref(code):
            return make_response("Invalid referral code", 400)
        return make_response(render_template("index.html", ref=code.upper()), 302,
                             {"Location": f"/?ref={code.upper()}"})

    @app.get("/")
    def index():
        ref = normalise_ref(request.args.get("ref"))
        if ref:
            # survive a redirect/reload without depending on the query string
            response = make_response(render_template("index.html", ref=ref))
            response.set_cookie("gp_ref", ref, max_age=60 * 60 * 24 * 90, samesite="Lax")
            return response
        return render_template("index.html", ref=None)

    @app.get("/healthz")
    def healthz():
        return jsonify({"status": "ok", "apk_present": apk_path.is_file()})

    return app


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Aviator landing page + APK download")
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="run the landing server")
    serve.add_argument("--apk", default=str(DEFAULT_APK))
    serve.add_argument("--host", default="0.0.0.0")
    serve.add_argument("--port", type=int, default=8090)
    serve.add_argument("--sdk-root", default=None, help="ANDROID_SDK_ROOT, for aapt metadata")

    verify = sub.add_parser("verify", help="check an APK against an expected SHA-256")
    verify.add_argument("--apk", required=True)
    verify.add_argument("--sha256", required=True)

    info = sub.add_parser("info", help="print release metadata for an APK")
    info.add_argument("--apk", required=True)
    info.add_argument("--sdk-root", default=None)

    args = parser.parse_args(argv)

    if args.command == "serve":
        apk = Path(args.apk).resolve()
        if not apk.is_file():
            print(f"warning: APK not found at {apk}", file=sys.stderr)
            print("         build one with: pnpm --filter @gp/mobile apk:release", file=sys.stderr)
        app = create_app(apk, args.sdk_root)
        app.run(host=args.host, port=args.port, debug=False)
        return 0

    if args.command == "verify":
        apk = Path(args.apk)
        try:
            release = describe_apk(apk, aapt_badging(apk))
        except FileNotFoundError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
        ok = release.sha256.lower() == args.sha256.lower().removeprefix("sha256:")
        print(f"file:   {release.filename}")
        print(f"size:   {release.size_human} ({release.size_bytes} bytes)")
        print(f"actual: sha256:{release.sha256}")
        print(f"expect: sha256:{args.sha256.lower().removeprefix('sha256:')}")
        print("result: MATCH" if ok else "result: MISMATCH")
        return 0 if ok else 1

    if args.command == "info":
        apk = Path(args.apk)
        try:
            release = describe_apk(apk, aapt_badging(apk, args.sdk_root))
        except FileNotFoundError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
        print(f"filename:     {release.filename}")
        print(f"version:      {release.version_name} (code {release.version_code})")
        print(f"minSdk:       {release.min_sdk}")
        print(f"targetSdk:    {release.target_sdk}")
        print(f"size:         {release.size_human} ({release.size_bytes} bytes)")
        print(f"sha256:       {release.sha256}")
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
