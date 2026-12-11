# -*- coding: utf-8 -*-
"""Task 2.1 门机制检验器 v1（N1 两类负控各红不同分支＋正控＋上游新字段三断言）。
逻辑审查：沙箱副本（copy t34 LF pristine・不动研究批源码树）→构造子集 manifest→
  subprocess 跑真 apply_patches_v1.py CLI→断言 RC＋拒分支字样。每臂独立沙箱。
安全审查：写仅落 tempfile 沙箱；无网络无 GPU；不改源码树/交付仓。
臂：P 正控（零冲突 modify 放行）／N1a 冲突型→unreviewed-conflict／N1b 字节漂移→theirs-sha-drift／
  N1c 路径碰撞→path-collision／A 三断言 pristine 绿／Aneg 断言负控（删字段→post-assertion）。
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(sys.argv[1])          # 工作区根
SERIES = ROOT / "tmp/基座升级执行-scratch/patch-series-v1/patch-series-v1.json"
BLOBS = ROOT / "tmp/基座升级执行-scratch/patch-series-v1/blobs"
T34 = ROOT / "tmp/基座升级-scratch/t34"
APPLY = ROOT / "vllm-sm75-gpustack-backend/docker/helpers/apply_patches_v1.py"

series = json.loads(SERIES.read_text(encoding="utf-8"))
entries = {e["target"]: e for e in series["entries"]}


def make_pristine(td: Path, files: list[str]) -> Path:
    p = td / "pristine"
    for rel in files:
        src = T34 / rel
        if src.exists():
            dst = p / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(src.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n"))
    return p


def run_apply(pristine: Path, sub_entries: list[dict], td: Path, post=None):
    s = {"schema": "sm75-patch-series-v1", "entries": sub_entries,
         "post_assertions": post or []}
    sf = td / "series.json"
    sf.write_text(json.dumps(s, ensure_ascii=False), encoding="utf-8")
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    proc = subprocess.run([sys.executable, str(APPLY), "--pristine", str(pristine),
                           "--series", str(sf), "--blobs", str(BLOBS),
                           "--fail-on-unreviewed-conflict"],
                          capture_output=True, text=True, encoding="utf-8",
                          errors="replace", env=env)
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


results = []


def check(name, cond, detail=""):
    results.append((name, cond, detail))
    print(f"{'PASS' if cond else 'FAIL'} {name} {detail}")


# 选件
zero = next(e for e in series["entries"] if e["kind"] == "modify" and e["conflict_hunks"] == 0 and e.get("theirs_sha256"))
conf = next(e for e in series["entries"] if e["kind"] == "modify" and e["conflict_hunks"] > 0 and e.get("theirs_sha256"))
print(f"正控件={zero['target']}（hunks=0）；冲突件={conf['target']}（hunks={conf['conflict_hunks']}）")

# P 正控：零冲突 modify 放行
with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    p = make_pristine(td, [zero["target"]])
    rc, out = run_apply(p, [zero], td)
    check("P 正控零冲突放行", rc == 0 and "PASS" in out, f"rc={rc}")

# N1a 冲突型→unreviewed-conflict
with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    p = make_pristine(td, [conf["target"]])
    rc, out = run_apply(p, [conf], td)
    check("N1a 冲突型红冲突分支", rc == 1 and "unreviewed-conflict" in out, f"rc={rc}")

# N1b 字节漂移→theirs-sha-drift（改 pristine 目标一字节・不改 manifest）
with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    p = make_pristine(td, [zero["target"]])
    tf = p / zero["target"]
    tf.write_bytes(tf.read_bytes() + b"\n# drift\n")
    rc, out = run_apply(p, [zero], td)
    check("N1b 字节漂移红sha分支", rc == 1 and "theirs-sha-drift" in out, f"rc={rc}")

# N1c 路径碰撞→path-collision（伪造 new 件目标已存在）
with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    p = make_pristine(td, [zero["target"]])
    fake_new = {"target": zero["target"], "kind": "new",
                "ours_sha256": zero["ours_sha256"], "ours_blob": zero["ours_blob"],
                "conflict_reviewed": False, "conflict_hunks": 0}
    rc, out = run_apply(p, [fake_new], td)
    check("N1c 路径碰撞红碰撞分支", rc == 1 and "path-collision" in out, f"rc={rc}")

# A 三断言：pristine 0.34 上游新字段在位（直接对 t34 沙箱跑后置断言・零冲突件应用后核）
with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    assert_files = ["config/cache.py", "engine/arg_utils.py", "platforms/cuda.py"]
    p = make_pristine(td, assert_files)
    # 用零冲突件子集（含 cache.py 若零冲突）触发应用＋后置断言；否则直接核 pristine 字段
    sub = [e for e in series["entries"] if e["target"] in assert_files and e["kind"] == "modify" and e["conflict_hunks"] == 0 and e.get("theirs_sha256")]
    rc, out = run_apply(p, sub, td, post=series["post_assertions"])
    check("A 三断言绿（上游新字段保留）", rc == 0, f"rc={rc} sub={len(sub)}")

# Aneg 断言负控：删 cache.py 之 enable_extensible_kv_cache 字段→post-assertion 红
with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    p = make_pristine(td, ["config/cache.py"])
    cf = p / "config/cache.py"
    txt = cf.read_text(encoding="utf-8")
    cf.write_text(txt.replace("enable_extensible_kv_cache", "removed_field_xxx"), encoding="utf-8")
    # 直接调后置断言（应用零冲突件后核）——用空 entries 不行（manifest 缺件拒）；构造对 cache.py 的 modify 零冲突件
    ce = entries.get("config/cache.py")
    if ce and ce["conflict_hunks"] == 0 and ce.get("theirs_sha256"):
        # theirs sha 需要匹配被改后的文件——改字段会先触 theirs-sha-drift；故断言负控须独立核 post_assertions
        pass
    # 独立核 post_assertions 函数（删字段后必红）——import 应用器模块
    sys.path.insert(0, str(APPLY.parent))
    import importlib.util
    spec = importlib.util.spec_from_file_location("ap", APPLY)
    ap = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ap)
    try:
        ap.post_assertions({"post_assertions": series["post_assertions"]}, p)
        check("Aneg 断言负控红", False, "删字段后未拒")
    except ap.Reject as r:
        check("Aneg 断言负控红post-assertion", r.branch == "post-assertion", f"branch={r.branch}")

print("\n== 汇总 ==")
npass = sum(1 for _, c, _ in results if c)
print(f"{npass}/{len(results)} PASS")
for n, c, d in results:
    if not c:
        print(f"  FAIL {n} {d}")
sys.exit(0 if npass == len(results) else 1)