# -*- coding: utf-8 -*-
"""Task 2.1 门机制检验器 v2（W1 六臂＋v2 内容保留回归门・修 merge3 参数序倒置）。
v2 新增（治 v1 fail-open 内容级缺陷：干净合并 rc=0 却静默丢我方新增）：
  P2 真实零冲突件内容保留（merged!=theirs，我方改动须显现）；
  P3 合成标记保留正控（自包含 base/ours/theirs，我方标记＋上游改动皆须保留）；
  N2 合成标记修前对照臂（同合成走 v1 倒置应用器⇒标记被丢⇒证 P3 判别力非恒真）。
逻辑审查：沙箱副本（copy t34 LF pristine・不动研究批源码树）→subprocess 跑真应用器 CLI→断言 RC＋拒分支＋内容。
安全审查：写仅落 tempfile 沙箱；无网络无 GPU；不改源码树/交付仓。
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(sys.argv[1])
SERIES = ROOT / "tmp/基座升级执行-scratch/patch-series-v1/patch-series-v1.json"
BLOBS = ROOT / "tmp/基座升级执行-scratch/patch-series-v1/blobs"
T34 = ROOT / "tmp/基座升级-scratch/t34"
HELPERS = ROOT / "vllm-sm75-gpustack-backend/docker/helpers"
APPLY = HELPERS / "apply_patches_v2.py"        # 被测＝v2（修后）
APPLY_V1 = HELPERS / "apply_patches_v1.py"     # 修前对照臂＝v1（倒置・冻结）

series = json.loads(SERIES.read_text(encoding="utf-8"))
entries = {e["target"]: e for e in series["entries"]}


def make_pristine(td, files):
    p = td / "pristine"
    for rel in files:
        src = T34 / rel
        if src.exists():
            dst = p / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(src.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n"))
    return p


def run_apply(pristine, sub_entries, td, post=None, apply=None):
    s = {"schema": "sm75-patch-series-v1", "entries": sub_entries, "post_assertions": post or []}
    sf = td / "series.json"
    sf.write_text(json.dumps(s, ensure_ascii=False), encoding="utf-8")
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    proc = subprocess.run([sys.executable, str(apply or APPLY), "--pristine", str(pristine),
                           "--series", str(sf), "--blobs", str(BLOBS), "--fail-on-unreviewed-conflict"],
                          capture_output=True, text=True, encoding="utf-8", errors="replace", env=env)
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


results = []


def check(name, cond, detail=""):
    results.append((name, cond, detail))
    print(f"{'PASS' if cond else 'FAIL'} {name} {detail}")


zero = next(e for e in series["entries"] if e["kind"] == "modify" and e["conflict_hunks"] == 0 and e.get("theirs_sha256"))
conf = next(e for e in series["entries"] if e["kind"] == "modify" and e["conflict_hunks"] > 0 and e.get("theirs_sha256"))
print(f"正控件={zero['target']}（hunks=0）；冲突件={conf['target']}（hunks={conf['conflict_hunks']}）")

# P 正控：零冲突 modify 放行
with tempfile.TemporaryDirectory() as td:
    td = Path(td); p = make_pristine(td, [zero["target"]])
    rc, out = run_apply(p, [zero], td)
    check("P 正控零冲突放行", rc == 0 and "PASS" in out, f"rc={rc}")

# P2 真实零冲突件内容保留（v2 修后 merged!=theirs；v1 倒置会 merged==theirs 丢改动）
with tempfile.TemporaryDirectory() as td:
    td = Path(td); p = make_pristine(td, [zero["target"]])
    rc, out = run_apply(p, [zero], td)
    applied = (p / zero["target"]).read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    theirs = (T34 / zero["target"]).read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    check("P2 真实零冲突件我方改动保留", rc == 0 and applied != theirs, f"rc={rc} merged==theirs(丢改动)?{applied == theirs}")

# N1a 冲突型→unreviewed-conflict
with tempfile.TemporaryDirectory() as td:
    td = Path(td); p = make_pristine(td, [conf["target"]])
    rc, out = run_apply(p, [conf], td)
    check("N1a 冲突型红冲突分支", rc == 1 and "unreviewed-conflict" in out, f"rc={rc}")

# N1b 字节漂移→theirs-sha-drift
with tempfile.TemporaryDirectory() as td:
    td = Path(td); p = make_pristine(td, [zero["target"]])
    tf = p / zero["target"]; tf.write_bytes(tf.read_bytes() + b"\n# drift\n")
    rc, out = run_apply(p, [zero], td)
    check("N1b 字节漂移红sha分支", rc == 1 and "theirs-sha-drift" in out, f"rc={rc}")

# N1c 路径碰撞→path-collision
with tempfile.TemporaryDirectory() as td:
    td = Path(td); p = make_pristine(td, [zero["target"]])
    fake_new = {"target": zero["target"], "kind": "new", "ours_sha256": zero["ours_sha256"],
                "ours_blob": zero["ours_blob"], "conflict_reviewed": False, "conflict_hunks": 0}
    rc, out = run_apply(p, [fake_new], td)
    check("N1c 路径碰撞红碰撞分支", rc == 1 and "path-collision" in out, f"rc={rc}")

# A 三断言：上游新字段保留
with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    assert_files = ["config/cache.py", "engine/arg_utils.py", "platforms/cuda.py"]
    p = make_pristine(td, assert_files)
    sub = [e for e in series["entries"] if e["target"] in assert_files and e["kind"] == "modify" and e["conflict_hunks"] == 0 and e.get("theirs_sha256")]
    rc, out = run_apply(p, sub, td, post=series["post_assertions"])
    check("A 三断言绿（上游新字段保留）", rc == 0, f"rc={rc} sub={len(sub)}")

# Aneg 断言负控：删字段→post-assertion 红
with tempfile.TemporaryDirectory() as td:
    td = Path(td); p = make_pristine(td, ["config/cache.py"])
    cf = p / "config/cache.py"
    cf.write_text(cf.read_text(encoding="utf-8").replace("enable_extensible_kv_cache", "removed_field_xxx"), encoding="utf-8")
    sys.path.insert(0, str(HELPERS))
    import importlib.util
    spec = importlib.util.spec_from_file_location("ap", APPLY)
    ap = importlib.util.module_from_spec(spec); spec.loader.exec_module(ap)
    try:
        ap.post_assertions({"post_assertions": series["post_assertions"]}, p)
        check("Aneg 断言负控红", False, "删字段后未拒")
    except ap.Reject as r:
        check("Aneg 断言负控红post-assertion", r.branch == "post-assertion", f"branch={r.branch}")


# 合成标记保留臂（自包含・决定性回归门）
def synthetic_arm(apply_script):
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        blobs = td / "blobs"; (blobs / "base").mkdir(parents=True); (blobs / "ours").mkdir(parents=True)
        base = b"A\nB\nC\nD\nE\n"
        ours = b"A\nB\nSM75_OVERLAY_MARKER\nC\nD\nE\n"
        theirs = b"A\nB\nC\nD\nE_CHANGED\n"
        (blobs / "base" / "syn.py").write_bytes(base)
        (blobs / "ours" / "syn.py").write_bytes(ours)
        pristine = td / "pristine"; pristine.mkdir()
        (pristine / "syn.py").write_bytes(theirs)
        sha = lambda b: hashlib.sha256(b).hexdigest()
        entry = {"target": "syn.py", "kind": "modify", "base_sha256": sha(base), "ours_sha256": sha(ours),
                 "theirs_sha256": sha(theirs), "base_blob": "base/syn.py", "ours_blob": "ours/syn.py",
                 "conflict_reviewed": False, "conflict_hunks": 0}
        s = {"schema": "sm75-patch-series-v1", "entries": [entry], "post_assertions": []}
        sf = td / "series.json"; sf.write_text(json.dumps(s), encoding="utf-8")
        env = dict(os.environ, PYTHONIOENCODING="utf-8")
        proc = subprocess.run([sys.executable, str(apply_script), "--pristine", str(pristine),
                               "--series", str(sf), "--blobs", str(blobs), "--fail-on-unreviewed-conflict"],
                              capture_output=True, text=True, encoding="utf-8", errors="replace", env=env)
        applied = (pristine / "syn.py").read_text(encoding="utf-8") if proc.returncode == 0 else ""
        return proc.returncode, ("SM75_OVERLAY_MARKER" in applied), ("E_CHANGED" in applied)


# P3 合成标记保留正控（v2：我方标记＋上游改动皆保留）
rc, marker, upstream = synthetic_arm(APPLY)
check("P3 合成标记保留正控(v2)", rc == 0 and marker and upstream, f"rc={rc} marker={marker} upstream={upstream}")

# N2 合成标记修前对照臂（v1 倒置：干净合并 rc=0 但我方标记被丢⇒证 P3 判别力）
rc1, marker1, upstream1 = synthetic_arm(APPLY_V1)
check("N2 修前对照臂v1丢标记(证判别力)", rc1 == 0 and not marker1, f"rc={rc1} marker={marker1}(v1应丢) upstream={upstream1}")

print("\n== 汇总 ==")
npass = sum(1 for _, c, _ in results if c)
print(f"{npass}/{len(results)} PASS")
for n, c, d in results:
    if not c:
        print(f"  FAIL {n} {d}")
sys.exit(0 if npass == len(results) else 1)