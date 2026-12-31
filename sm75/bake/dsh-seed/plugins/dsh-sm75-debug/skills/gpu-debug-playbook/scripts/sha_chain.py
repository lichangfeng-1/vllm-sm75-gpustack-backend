#!/usr/bin/env python3
"""sha_chain.py — sha 清单生成与三侧对拍。

用法:
  sha_chain.py manifest <dir> [--out list.txt]     # 递归生成 sha256 清单
  sha_chain.py verify   <list.txt> [--root dir]    # 按清单逐件复核
  sha_chain.py compare  <a.txt> <b.txt>            # 两份清单逐件 diff（三侧对拍用）

清单行格式: <sha256>  <相对路径>（与 sha256sum 输出兼容）。
退出码: 0=全等/全过; 1=有差异/缺失; 2=输入错误。
"""
import hashlib
import os
import sys


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for blk in iter(lambda: f.read(1 << 20), b""):
            h.update(blk)
    return h.hexdigest()


def manifest(root, out=None):
    rows = []
    for dirpath, _, files in os.walk(root):
        for fn in files:
            fp = os.path.join(dirpath, fn)
            rel = os.path.relpath(fp, root).replace("\\", "/")
            rows.append((sha256_file(fp), rel))
    rows.sort(key=lambda x: x[1])
    text = "\n".join(f"{s}  {r}" for s, r in rows) + "\n"
    if out:
        with open(out, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"MANIFEST_WRITTEN {out} files={len(rows)}")
    else:
        sys.stdout.write(text)
    return 0


def load_list(p):
    d = {}
    with open(p, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if not line or line.startswith("#"):
                continue
            parts = line.split("  ", 1)
            if len(parts) != 2:
                raise SystemExit("BAD_LIST_LINE: " + line[:80])
            d[parts[1]] = parts[0]
    return d


def verify(list_path, root="."):
    want = load_list(list_path)
    bad = 0
    for rel, sha in sorted(want.items()):
        fp = os.path.join(root, rel)
        if not os.path.isfile(fp):
            print(f"MISSING {rel}")
            bad += 1
            continue
        got = sha256_file(fp)
        if got != sha:
            print(f"MISMATCH {rel} got={got[:16]} want={sha[:16]}")
            bad += 1
    print("VERIFY", "OK all=%d" % len(want) if bad == 0 else "FAIL bad=%d/%d" % (bad, len(want)))
    return 0 if bad == 0 else 1


def compare(a_path, b_path):
    a, b = load_list(a_path), load_list(b_path)
    only_a = sorted(set(a) - set(b))
    only_b = sorted(set(b) - set(a))
    diff = sorted(k for k in (set(a) & set(b)) if a[k] != b[k])
    for k in only_a:
        print("ONLY_IN_A", k)
    for k in only_b:
        print("ONLY_IN_B", k)
    for k in diff:
        print("DIFF", k, a[k][:16], "->", b[k][:16])
    ok = not (only_a or only_b or diff)
    print("COMPARE", "IDENTICAL n=%d" % len(a) if ok else
          "DIFFERENT onlyA=%d onlyB=%d diff=%d" % (len(only_a), len(only_b), len(diff)))
    return 0 if ok else 1


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    cmd = argv[1]
    if cmd == "manifest":
        out = None
        if "--out" in argv:
            out = argv[argv.index("--out") + 1]
        return manifest(argv[2], out)
    if cmd == "verify":
        root = "."
        if "--root" in argv:
            root = argv[argv.index("--root") + 1]
        return verify(argv[2], root)
    if cmd == "compare":
        return compare(argv[2], argv[3])
    print("UNKNOWN_CMD", cmd)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))