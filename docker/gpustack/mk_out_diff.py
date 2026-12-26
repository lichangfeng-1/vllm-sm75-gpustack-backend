#!/usr/bin/env python3
"""Write the engine delta into /out as an absolute-path mirror.

Compares the pristine snapshot (taken before any modification) against the
final site for the paths we touch, and copies only changed/new files. The
whole site-packages tree is NOT mirrored: the final image layer must stay
small (base image already carries unchanged files).

Usage: python3 mk_out_diff.py <site_packages_dir>
"""
import hashlib
import os
import shutil
import sys
from pathlib import Path

PRISTINE = Path("/pristine-site")
SITE = Path(sys.argv[1])
OUT = Path("/out")
assert not str(SITE).startswith(str(OUT)), "SITE inside /out"

# Directories/top-level entries that the build can modify or create.
# flashinfer/decode.py is patched by beta7 patch_flashinfer.py (outside vllm).
SCAN = [
    "vllm",
    "vllm_sm75",
    "vllm_sm75_flashqla.py",
    "flash_qla_legacy_gdn.so",
    "flashinfer/decode.py",
]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def iter_files(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d != "__pycache__")
        for name in sorted(filenames):
            if name.endswith((".pyc", ".pyo")):
                continue
            yield Path(dirpath) / name


def main() -> int:
    changed, added, scanned = [], [], 0
    for entry in SCAN:
        post_root = SITE / entry
        if not post_root.exists():
            continue
        pre_root = PRISTINE / entry
        if post_root.is_file():
            scanned += 1
            if not pre_root.is_file() or sha256(pre_root) != sha256(post_root):
                rel = post_root.relative_to(SITE)
                dst = OUT / str(SITE).lstrip("/") / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(post_root, dst)
                (changed if pre_root.is_file() else added).append(str(rel))
            continue
        for src in iter_files(post_root):
            scanned += 1
            rel = src.relative_to(SITE)
            ref = PRISTINE / rel
            if ref.is_file():
                if ref.stat().st_size == src.stat().st_size and sha256(ref) == sha256(src):
                    continue
                changed.append(str(rel))
            else:
                added.append(str(rel))
            dst = OUT / str(SITE).lstrip("/") / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)

    # dist-info for the gated package (new top-level dirs next to vllm_sm75/)
    for di in sorted(SITE.glob("vllm_sm75-*.dist-info")):
        if not di.is_dir():
            continue
        pre_di = PRISTINE / di.name
        if pre_di.exists():
            continue
        for src in iter_files(di):
            rel = src.relative_to(SITE)
            dst = OUT / str(SITE).lstrip("/") / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            added.append(str(rel))

    report = OUT / "opt/gpustack-build"
    report.mkdir(parents=True, exist_ok=True)
    (report / "engine-changed-files.txt").write_text(
        "# scanned=%d changed=%d added=%d\n" % (scanned, len(changed), len(added))
        + "\n".join("M " + p for p in changed)
        + "\n"
        + "\n".join("A " + p for p in added)
        + "\n",
        encoding="utf-8",
    )
    print("ENGINE_DIFF scanned=%d changed=%d added=%d" % (scanned, len(changed), len(added)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
