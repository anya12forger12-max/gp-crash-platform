"""Release metadata for the landing page.

The checksum and size shown to users are **always computed from the APK file on
disk**, never hard-coded. A download page that advertises a stale or wrong
SHA-256 is worse than one that shows nothing: it teaches users to trust a
verification step that silently passes.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, asdict
from pathlib import Path

# streaming read: an APK is multi-megabyte and we do not want it in memory
_CHUNK = 1024 * 1024

# com.gp.crash, versionCode, versionName as emitted by `aapt dump badging`
_BADGING = re.compile(r"versionCode='(?P<code>\d+)'.*?versionName='(?P<name>[^']+)'")


@dataclass(frozen=True)
class Release:
    """Everything the page needs to describe one APK."""

    filename: str
    size_bytes: int
    sha256: str
    version_name: str
    version_code: int
    min_sdk: int | None = None
    target_sdk: int | None = None

    @property
    def size_human(self) -> str:
        return human_size(self.size_bytes)

    def to_dict(self) -> dict:
        data = asdict(self)
        data["size_human"] = self.size_human
        return data


def human_size(num_bytes: int) -> str:
    """3,178,658 -> '3.03 MB'. Decimal units, matching what Android settings show."""
    if num_bytes < 1024:
        return f"{num_bytes} B"
    kb = num_bytes / 1024
    if kb < 1024:
        return f"{kb:.0f} KB"
    return f"{kb / 1024:.2f} MB"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(_CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def _parse_badging(badging: str) -> dict:
    """Pull version + sdk levels out of `aapt dump badging` output.

    Best-effort: aapt may be absent (e.g. a web-only deploy), in which case the
    page still serves the file, it just shows less detail.
    """
    info: dict = {"version_name": "unknown", "version_code": 0, "min_sdk": None, "target_sdk": None}
    if match := _BADGING.search(badging):
        info["version_code"] = int(match.group("code"))
        info["version_name"] = match.group("name")
    if match := re.search(r"sdkVersion:'(?P<v>\d+)'", badging):
        info["min_sdk"] = int(match.group("v"))
    if match := re.search(r"targetSdkVersion:'(?P<v>\d+)'", badging):
        info["target_sdk"] = int(match.group("v"))
    return info


def describe_apk(apk: Path, badging: str = "") -> Release:
    """Describe an APK from the file itself, plus optional aapt badging text."""
    if not apk.is_file():
        raise FileNotFoundError(f"APK not found: {apk}")
    parsed = _parse_badging(badging)
    return Release(
        filename=apk.name,
        size_bytes=apk.stat().st_size,
        sha256=sha256_file(apk),
        version_name=parsed["version_name"],
        version_code=parsed["version_code"],
        min_sdk=parsed["min_sdk"],
        target_sdk=parsed["target_sdk"],
    )


class ReleaseCache:
    """Memoises :func:`describe_apk`, keyed on the APK's identity on disk.

    Keying on (mtime, size) means editing the APK invalidates the entry, so a
    rebuilt APK can never be described using the previous build's checksum.
    """

    def __init__(self, apk: Path, badging: str = "") -> None:
        self._apk = apk
        self._badging = badging
        self._key: tuple[float, int] | None = None
        self._release: Release | None = None

    def get(self) -> Release:
        stat = self._apk.stat()
        key = (stat.st_mtime, stat.st_size)
        if self._release is None or key != self._key:
            self._release = describe_apk(self._apk, self._badging)
            self._key = key
        return self._release

    def verify(self, expected_sha256: str) -> bool:
        return self.get().sha256.lower() == expected_sha256.lower()
