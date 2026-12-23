#!/usr/bin/env python3
"""Build deterministic npm-style tarballs for the SM75 local DSH plugins.

Reads docker/gpustack/panel/dsh-seed/plugins/<name>/ and writes
docker/gpustack/panel/dsh-seed/plugins-pkg/<name>-<version>.tgz plus
SHA256SUMS (sorted). Deterministic: entries rooted at `package/`, sorted by
name, mtime=0, uid/gid=0, uname/gname empty, USTAR format, gzip mtime=0.
Re-run after editing a seed plugin; commit the .tgz and SHA256SUMS together.

Usage: python3 docker/gpustack/pack-dsh-seed-plugins.py [--check]
"""
import gzip
import hashlib
import io
import json
import sys
import tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGINS = HERE / "panel" / "dsh-seed" / "plugins"
OUT = HERE / "panel" / "dsh-seed" / "plugins-pkg"
NAMES = ("dsh-firecrawl", "dsh-mineru")


def build(name: str) -> tuple[str, bytes]:
    src = PLUGINS / name
    manifest = json.loads((src / "package.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    entries = {}
    for f in sorted(p for p in src.rglob("*") if p.is_file()):
        rel = f.relative_to(src)
        for parent in rel.parents:
            if str(parent) != ".":
                entries["package/" + parent.as_posix()] = None
        entries["package/" + rel.as_posix()] = f
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for arc in sorted(entries):
            path = entries[arc]
            ti = tarfile.TarInfo(arc)
            ti.mtime = 0
            ti.uid = ti.gid = 0
            ti.uname = ti.gname = ""
            if path is None:
                ti.type = tarfile.DIRTYPE
                ti.mode = 0o755
                tar.addfile(ti)
            else:
                data = path.read_bytes()
                ti.size = len(data)
                ti.mode = 0o644
                tar.addfile(ti, io.BytesIO(data))
    gz = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=gz, mtime=0) as g:
        g.write(raw.getvalue())
    return f"{name}-{version}.tgz", gz.getvalue()


def main() -> int:
    check = "--check" in sys.argv[1:]
    OUT.mkdir(parents=True, exist_ok=True)
    sums = []
    for name in NAMES:
        filename, data = build(name)
        dest = OUT / filename
        digest = hashlib.sha256(data).hexdigest()
        sums.append(f"{digest}  {filename}")
        if check:
            current = dest.read_bytes() if dest.is_file() else None
            if current != data:
                print("MISMATCH", filename, flush=True)
                return 1
        else:
            dest.write_bytes(data)
        print(f"{digest}  {filename}", flush=True)
    sums_text = "\n".join(sorted(sums)) + "\n"
    sums_path = OUT / "SHA256SUMS"
    if check:
        if sums_path.read_text(encoding="utf-8") != sums_text:
            print("MISMATCH SHA256SUMS", flush=True)
            return 1
    else:
        sums_path.write_bytes(sums_text.encode("utf-8"))
    print("PACK_DSH_SEED_PLUGINS_" + ("CHECK_OK" if check else "OK"), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
