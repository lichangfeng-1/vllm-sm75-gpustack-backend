#!/usr/bin/env python3
"""Build deterministic npm-style tarballs for the SM75 local DSH plugins.

Reads docker/gpustack/panel/dsh-seed/plugins/<name>/ and writes
docker/gpustack/panel/dsh-seed/plugins-pkg/<name>-<version>.tgz. The existing
plugins-pkg/SHA256SUMS is updated in place (line order preserved: only the rows
for rebuilt packages change; missing rows are appended sorted).

Deterministic: entries rooted at `package/`, sorted by name, mtime=0, uid/gid=0,
uname/gname empty, USTAR format, gzip mtime=0; text files normalize CRLF->LF
(so a Windows checkout produces the same bytes as a Linux checkout).
Re-run after editing a seed plugin; commit the .tgz and SHA256SUMS together.

`ipsenav-browser` is an npm package: dsh-seed/plugins/ipsenav-browser only holds
the expectation package.json, its tarball is the npm original and is never
rebuilt from source. The remaining 7 LOCAL_PLUGINS are packable.

Usage:
  python3 docker/gpustack/pack-dsh-seed-plugins.py                  # rebuild 7 packable plugins
  python3 docker/gpustack/pack-dsh-seed-plugins.py --check          # verify bytes + SHA256SUMS
  python3 docker/gpustack/pack-dsh-seed-plugins.py --names a,b      # rebuild a subset
"""
import gzip
import hashlib
import io
import json
import re
import sys
import tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGINS = HERE / "panel" / "dsh-seed" / "plugins"
OUT = HERE / "panel" / "dsh-seed" / "plugins-pkg"

# 8 LOCAL_PLUGINS (aligned with console/dsh-seed.mjs); ipsenav-browser is
# expectation-manifest-only (its tgz is the npm package), so it is not packed here.
LOCAL_PLUGINS = (
    "dsh-firecrawl",
    "dsh-mineru",
    "dsh-lo26",
    "dsh-gsd",
    "ipsenav-browser",
    "dsh-ppt-master",
    "dsh-sm75-debug",
    "dsh-zh-first",
)
NOT_PACKED = ("ipsenav-browser",)
NAMES = tuple(n for n in LOCAL_PLUGINS if n not in NOT_PACKED)
TEXT_SUFFIXES = {".md", ".js", ".mjs", ".cjs", ".json", ".yml", ".yaml", ".txt",
                 ".py", ".sh", ".svg", ".html", ".css", ".toml", ".xml"}
SUM_RE = re.compile(r"^([0-9a-f]{64})  (.+)$")


def read_normalized(path: Path) -> bytes:
    data = path.read_bytes()
    if path.suffix.lower() in TEXT_SUFFIXES:
        data = data.replace(b"\r\n", b"\n")
    return data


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
                data = read_normalized(path)
                ti.size = len(data)
                ti.mode = 0o644
                tar.addfile(ti, io.BytesIO(data))
    gz = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=gz, mtime=0) as g:
        g.write(raw.getvalue())
    return f"{name}-{version}.tgz", gz.getvalue()


def merge_sums(existing: str, new_sums: dict) -> str:
    out = []
    seen = set()
    for line in existing.splitlines():
        if not line.strip():
            continue
        m = SUM_RE.match(line)
        if m and m.group(2) in new_sums:
            out.append(f"{new_sums[m.group(2)]}  {m.group(2)}")
            seen.add(m.group(2))
        else:
            out.append(line)
    for filename in sorted(new_sums):
        if filename not in seen:
            out.append(f"{new_sums[filename]}  {filename}")
    return "\n".join(out) + "\n"


def parse_names(argv: list) -> tuple:
    for i, arg in enumerate(argv):
        if arg == "--names" and i + 1 < len(argv):
            names = tuple(x.strip() for x in argv[i + 1].split(",") if x.strip())
            bad = [n for n in names if n not in NAMES]
            if bad:
                raise SystemExit(f"unknown or unpackable names: {bad}; packable={NAMES}")
            return names
        if arg.startswith("--names="):
            names = tuple(x.strip() for x in arg.split("=", 1)[1].split(",") if x.strip())
            bad = [n for n in names if n not in NAMES]
            if bad:
                raise SystemExit(f"unknown or unpackable names: {bad}; packable={NAMES}")
            return names
    return NAMES


def main() -> int:
    args = sys.argv[1:]
    check = "--check" in args
    names = parse_names(args)
    OUT.mkdir(parents=True, exist_ok=True)
    sums_path = OUT / "SHA256SUMS"
    existing = sums_path.read_text(encoding="utf-8") if sums_path.is_file() else ""
    new_sums = {}
    for name in names:
        filename, data = build(name)
        dest = OUT / filename
        digest = hashlib.sha256(data).hexdigest()
        new_sums[filename] = digest
        if check:
            current = dest.read_bytes() if dest.is_file() else None
            if current != data:
                print("MISMATCH", filename, flush=True)
                return 1
        else:
            dest.write_bytes(data)
        print(f"{digest}  {filename}", flush=True)
    merged = merge_sums(existing, new_sums)
    if check:
        if existing != merged:
            print("MISMATCH SHA256SUMS", flush=True)
            return 1
    else:
        sums_path.write_bytes(merged.encode("utf-8"))
    print("PACK_DSH_SEED_PLUGINS_" + ("CHECK_OK" if check else "OK"), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
