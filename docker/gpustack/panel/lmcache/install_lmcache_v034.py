#!/usr/bin/env python3
"""Install the pinned SM75 LMCache 0.5.8 wheel without resolving dependencies."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata as metadata
import json
from pathlib import Path
import platform
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / "canonical-058.json"
DIST = ROOT / "dist"
PROBE = ROOT / "probe_lmcache_v034.py"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def verify_artifacts() -> dict:
    manifest = load_manifest()
    build = manifest["build"]
    wheel = DIST / build["wheel"]["filename"]
    sdist = DIST / manifest["upstream"]["sdist"]["filename"]
    for path, expected in ((wheel, build["wheel"]["sha256"]),
                           (sdist, manifest["upstream"]["sdist"]["sha256"])):
        if not path.is_file() or sha256(path) != expected:
            raise RuntimeError(f"artifact SHA256 mismatch: {path.name}")
    native = {item["filename"]: item for item in build["nativeLibraries"]}
    with zipfile.ZipFile(wheel) as archive:
        names = set(archive.namelist())
        for member, expected in build["wheelMembers"].items():
            if member not in names or hashlib.sha256(archive.read(member)).hexdigest() != expected:
                raise RuntimeError(f"wheel module SHA256 mismatch: {member}")
        shared = sorted(name for name in names if name.endswith(".so"))
        expected_shared = sorted(f"lmcache/{name}" for name in native)
        if shared != expected_shared:
            raise RuntimeError("wheel native library member set differs from manifest")
        for name, item in native.items():
            path = DIST / name
            if not path.is_file() or sha256(path) != item["sha256"]:
                raise RuntimeError(f"native library SHA256 mismatch: {name}")
            if hashlib.sha256(archive.read(f"lmcache/{name}")).hexdigest() != item["sha256"]:
                raise RuntimeError(f"wheel native library differs from dist copy: {name}")
    return manifest


def versions() -> dict[str, str]:
    return {dist.metadata["Name"].lower(): dist.version for dist in metadata.distributions()
            if dist.metadata.get("Name")}


def protected(installed: dict[str, str]) -> dict[str, str]:
    return {name: value for name, value in installed.items()
            if name in {"torch", "torchvision", "torchaudio", "vllm"}
            or name.startswith(("nvidia-", "flashinfer"))}


def check_stack(installed: dict[str, str]) -> None:
    manifest = load_manifest()
    build = manifest["build"]
    expected = {"torch": build["torch"], "vllm": build["vllm"], "lmcache": manifest["version"]}
    for name, value in expected.items():
        if installed.get(name) != value:
            raise RuntimeError(f"{name} must be {value}, found {installed.get(name)}")


def install() -> None:
    if sys.version_info[:2] != (3, 12) or sys.platform != "linux" or platform.machine() != "x86_64":
        raise RuntimeError("SM75 LMCache 0.5.8 requires Linux x86_64 Python 3.12")
    manifest = verify_artifacts()
    before = versions()
    if before.get("torch") != manifest["build"]["torch"] or before.get("vllm") != manifest["build"]["vllm"]:
        raise RuntimeError("base Torch/vLLM versions differ from the pinned SM75 stack")
    wheel = DIST / manifest["build"]["wheel"]["filename"]
    subprocess.run([sys.executable, "-m", "pip", "install", "--no-cache-dir", "--no-deps",
                    "--force-reinstall", str(wheel)], check=True)
    after = versions()
    check_stack(after)
    if protected(before) != protected(after):
        raise RuntimeError("protected inference package versions changed during LMCache install")
    subprocess.run([sys.executable, str(PROBE), "--build-no-gpu"], check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--install", action="store_true")
    parser.add_argument("--build-no-gpu", action="store_true")
    args = parser.parse_args()
    verify_artifacts()
    if args.install:
        install()
    elif args.check:
        check_stack(versions())
    else:
        print(json.dumps({"ok": True, "artifacts": "verified", "installed": versions().get("lmcache")}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"LMCache_058_INSTALL_RED: {error}", file=sys.stderr)
        raise SystemExit(3)
