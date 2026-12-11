# SPDX-License-Identifier: Apache-2.0
"""SM75 源码路线 patch 应用器 v2（取代 copy2 覆盖＋base_sha256 门・Task 2.1 安全核心面）。

v2 修 v1 关键缺陷（Task 2.4 取证发现・fail-open 内容级）：merge3 三方合并参数序倒置。
  v1 误用 git merge-file(base, ours, theirs)＝current=base/ancestor=ours/other=theirs，
  把 ours 当 common ancestor⇒干净合并(rc=0)时我方新增被当「current 与 other 双方皆删」静默丢弃。
  实证：base=A B C D E／ours=A B OUR_ADD C D E／theirs=A B C D E_CHANGED⇒v1 结果丢 OUR_ADD。
  v2 正序 git merge-file(ours, base, theirs)＝current=ours/ancestor=base/other=theirs，
  我方新增与上游改动皆保留。W1 原 P 正控只核 rc=0 放行未核内容保留故漏网；v2 检验器补内容保留回归门。

fail-closed 全拒分支（W1・任何字节漂移不论冲突与否皆拒）：
  theirs-sha-drift   审查 pristine 0.34 目标件 sha 不符（manifest 钉死・Task 2.10）
  manifest-missing   manifest 缺件／目标件在 pristine 不存在（modify 型）
  base-sha-drift     base blob sha 不符
  ours-sha-drift     ours blob sha 不符
  path-collision     纯新增件目标路径在 pristine 已存在（伪造 0.34 同名件须拒）
  unreviewed-conflict 三方合并冲突且未经审查
  post-assertion     合并后上游新字段保留断言失败
两阶段：先全量校验（任何拒⇒abort 零写）→全过才落盘→后置三断言。
逻辑审查：只读 pristine＋blobs；git merge-file -p 三方合并；sha256 逐件核；LF 归一。
安全审查：fail-closed 兜底（任何异常⇒非零退出不写）；无网络；写仅落 --pristine 目标（构建容器内）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def lf(b: bytes) -> bytes:
    return b.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def has_conflict_markers(text: str) -> bool:
    return "<<<<<<<" in text or ">>>>>>>" in text


class Reject(Exception):
    def __init__(self, branch: str, target: str, detail: str = ""):
        self.branch = branch
        self.target = target
        self.detail = detail
        super().__init__(f"[{branch}] {target} {detail}")


def merge3(base: bytes, ours: bytes, theirs: bytes) -> tuple[str, int]:
    """git merge-file -p --diff3；返回 (merged_text, conflict_hunks)。RC>0=冲突数。
    参数序＝current=ours/ancestor=base/other=theirs（v2 修 v1 倒置・保我方新增不被静默丢）。"""
    with tempfile.TemporaryDirectory() as td:
        bp, op, tp = Path(td) / "base", Path(td) / "ours", Path(td) / "theirs"
        bp.write_bytes(base)
        op.write_bytes(ours)
        tp.write_bytes(theirs)
        proc = subprocess.run(
            ["git", "merge-file", "-p", "--diff3", str(op), str(bp), str(tp)],
            capture_output=True,
        )
        merged = proc.stdout.decode("utf-8", "replace")
        rc = proc.returncode
        if rc < 0:
            raise Reject("merge-error", str(tp), proc.stderr.decode("utf-8", "replace")[:200])
        return merged, rc


def validate_entry(entry: dict, pristine: Path, blobs: Path) -> tuple[str, bytes]:
    """校验单件・返回 (kind, result_bytes)；任何漂移抛 Reject。"""
    target = entry["target"]
    kind = entry["kind"]
    tpath = pristine / target
    if kind == "new":
        if tpath.exists():
            raise Reject("path-collision", target, "纯新增件目标在 pristine 已存在")
        ours_blob = blobs / entry["ours_blob"]
        if not ours_blob.exists():
            raise Reject("manifest-missing", target, f"ours blob 缺 {entry['ours_blob']}")
        data = lf(ours_blob.read_bytes())
        if sha256(data) != entry["ours_sha256"]:
            raise Reject("ours-sha-drift", target, "新增件 ours sha 不符")
        return kind, data
    # modify
    if not tpath.exists():
        raise Reject("manifest-missing", target, "modify 目标在 pristine 不存在")
    theirs = lf(tpath.read_bytes())
    if sha256(theirs) != entry["theirs_sha256"]:
        raise Reject("theirs-sha-drift", target, "pristine 0.34 字节漂移（不论冲突与否皆拒）")
    base_blob = blobs / entry["base_blob"]
    ours_blob = blobs / entry["ours_blob"]
    if not base_blob.exists() or not ours_blob.exists():
        raise Reject("manifest-missing", target, "base/ours blob 缺")
    base = lf(base_blob.read_bytes())
    ours = lf(ours_blob.read_bytes())
    if sha256(base) != entry["base_sha256"]:
        raise Reject("base-sha-drift", target, "base sha 不符")
    if sha256(ours) != entry["ours_sha256"]:
        raise Reject("ours-sha-drift", target, "ours sha 不符")
    merged, hunks = merge3(base, ours, theirs)
    if has_conflict_markers(merged) or hunks > 0:
        if not entry.get("conflict_reviewed", False):
            raise Reject("unreviewed-conflict", target, f"冲突 hunk={hunks} 未审查")
    return kind, merged.encode("utf-8")


def post_assertions(series: dict, pristine: Path) -> None:
    for a in series.get("post_assertions", []):
        f = pristine / a["file"]
        if not f.exists():
            raise Reject("post-assertion", a["file"], "断言目标件不存在")
        text = f.read_text(encoding="utf-8", errors="replace")
        for needle in a["contains"]:
            if needle not in text:
                raise Reject("post-assertion", a["file"], f"上游新字段缺失 {needle!r}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pristine", type=Path, required=True)
    ap.add_argument("--series", type=Path, required=True)
    ap.add_argument("--blobs", type=Path, required=True)
    ap.add_argument("--fail-on-unreviewed-conflict", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    series = json.loads(args.series.read_text(encoding="utf-8"))
    entries = series["entries"]
    if not entries:
        print("REJECT manifest-missing: entries 空")
        return 1

    # 阶段一：全量校验（任何拒⇒abort 零写）
    results: list[tuple[dict, str, bytes]] = []
    rejects: list[Reject] = []
    for e in entries:
        try:
            kind, data = validate_entry(e, args.pristine, args.blobs)
            results.append((e, kind, data))
        except Reject as r:
            rejects.append(r)
    if rejects:
        print(f"FAIL_CLOSED: {len(rejects)} 拒（零写）")
        for r in rejects:
            print(f"  REJECT {r.branch}\t{r.target}\t{r.detail}")
        return 1

    # 阶段二：全过才落盘
    if not args.dry_run:
        for e, kind, data in results:
            tpath = args.pristine / e["target"]
            tpath.parent.mkdir(parents=True, exist_ok=True)
            tpath.write_bytes(data)
        try:
            post_assertions(series, args.pristine)
        except Reject as r:
            print(f"FAIL_CLOSED post-assertion: {r}")
            return 1
    print(f"PASS: {len(results)} 件应用（modify={sum(1 for _,k,_ in results if k=='modify')} "
          f"new={sum(1 for _,k,_ in results if k=='new')}）dry_run={args.dry_run}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # fail-closed 兜底：任何未预期异常⇒非零退出
        print(f"FAIL_CLOSED unexpected: {exc}")
        sys.exit(1)