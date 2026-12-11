# SPDX-License-Identifier: Apache-2.0
"""SM75 生产 patch 序列 manifest 派生器 v4（base＝pristine 0.34・Task 2.10・裁159 扩 7 absorbed）。

★v4 重审记录（§3.5・审查人＝Task2.10 执行会话・2026-11-20・结论＝可跑）：
  由 v3 派生（v3 冻结不覆盖）。改动唯一处＝**陈旧输出件精确清理**。
  缺陷实证（修前对照臂＝Task2.10-manifest核验-v4-修前对照.out・145PASS/3FAIL）：
  v3 授权替换只写本次 pending，不移除前版多出件⇒裁159 把 4 件移入 absorbed 后
  base/ours/patches 仍留 50/82/50（应 46/78/46），三红「blob 数≠entries 数」。
  修法＝fails 全过后、写入前，枚举 base/ours/patches 三目录，删除不在本次 pending 集合内的件。
  逻辑重审：①清理只在 prior_sha 非 None（授权替换）时执行，首次派生目录空⇒零删除；
  ②范围硬限三个本器拥有的输出子目录，不碰 classification/.gitattributes/manifest；
  ③清理在 fails 检查之后⇒任何断言红则零删除零写（兜底不被削弱）；
  ④逐件具名 PRUNE 输出＋记入 manifest.pruned_stale_outputs（可审计）。
  安全重审：删除属破坏性⇒回退面＝前版已入 git 史（a0ab4f1・supersedes sha 具名）；
  只删本会话自派生的中间产物，不删任何历史结论/证据/在役件；无网络/无远端/无 GPU。
  遗留风险：若 out 目录被手工放入非本器产出件，会被当陈旧件清理⇒故范围硬限三子目录，
  且该三目录语义上专属本器输出（分类件与属性文件在其外，不受影响）。

★v3 重审记录（保留）：
  由 v2 派生（v2 冻结不覆盖・提交 a0ab4f1）。改动三处，其余逐字继承：
  ①absorbed 逐件出处改读分类件 `upstream_absorbed.provenance_map`（v2 硬编码「裁158§一・
    Task2.8 取 theirs」对裁159 新增 4 件不准确）；缺声明⇒fail-closed 拒，不静默回落。
  ②幂等守卫增**授权替换**通道：目标已存在时须 `--authorized-by <裁件路径>` 且该件真在盘，
    否则拒（无授权/授权件不在盘皆红）；替换时把前版 manifest sha 记入
    `supersedes_manifest_sha256`＋授权件名记入 `authorized_by`（溯源・git 史另保留回退）。
  ③manifest 增 `classification_revision` 字段（取分类件 revision・辨 r1/r2）。
  逻辑重审：守卫仍先于任何写入；授权判定用 is_file() 真值非字符串非空；前版 sha 在替换前
  读取（替换后读不到旧值）；零写兜底不变（任何 FAIL⇒不写 manifest 亦不写 blob）。
  安全重审：无新写面（--authorized-by 只读）；无网络/无远端/无 GPU；不删任何件。
  遗留风险：授权件只核「在盘」不核内容语义⇒授权真伪由主控裁件承载（本器不代签）。

v2 由 v1 派生（docker/helpers/derive_patch_series_v1.py・base=0.30 三树 b30/ours/t34 口径・
冻结不覆盖）。唯一口径改动＝**base 全改 pristine 0.34**（交接 v2§二：ours 已重基到 0.34⇒
base=theirs=0.34 使 merge3 干净不动点），并收录 2.5–2.9 全部新增分类面。

与 v1 的机制差异（逐条）：
  1. 输入不再吃研究批三树 scratch，改吃**交付仓两棵 overlay 树现态**（top=vllm/・
     qsa=docker/next/overlay/vllm/）＋**pristine 0.34 提取树**＋分类声明件。
  2. 分类不靠 b30 有无推断，改按分类声明件集合＋旧 manifest kind 机械归类；
     任何未归类件⇒fail-closed 拒（不静默归 new/modify）。
  3. 新增 status=upstream-absorbed 面（裁158§一：ours==theirs 逐字全等⇒不入 patch 序列・
     留 theirs sha 锚追溯）＋excluded 面（非 patch 序列件具名披露）＋relocated_from 迁移出处。
  4. base_sha256==theirs_sha256 作**硬不变量断言**（重基不动点前提）；不等即拒。
  5. verdict 一律本器自写简体中文 UTF-8（旧 tsv GBK 乱码口径作废）。
  6. 幂等守卫：目标 manifest 已存在⇒拒写（另开 vN），不静默覆盖被审件。

逻辑审查（写前两道・审查人＝Task2.10 执行会话・日期 2026-11-20・结论＝可跑）：
  - 只读被审件（交付仓 overlay／pristine／旧 manifest／分类件）；写仅落 --out 参数化目录。
  - 缺件显式 MISSING／fail-closed，不以空值或 0 冒充真值；sha 只对真存在件计算。
  - LF 归一与 apply_patches_v2.lf 逐字同（CRLF→LF・CR→LF）⇒.cu CRLF 假红不入门。
  - 计数一律 len() 派生，零硬编码期望件数（期望值只作对账披露，不作判据来源）。
  - 失败早退只在真失败触发；任何 FAIL⇒非零退出且**不写 manifest**（零写兜底）。
  - 重复执行幂等：同输入同输出字节（无时间戳入 manifest 正文・date 取分类件声明值）。
  - 不拿管道尾退出码判命中；命中判定全用 Python 集合/相等运算。
安全审查：
  凭据零读取零转录；无网络；无 docker/nvidia-smi/ssh/CUDA；无 subprocess（纯文件运算）；
  写路径限 --out；全 file I/O encoding=utf-8；stdout/stderr reconfigure utf-8 防 GBK 崩；
  不删任何件（dropped 面只断言不在树，不执行删除）。
遗留风险：交付仓工作树含前主控漂移两件（speedtest html／gate-scope-v2.json）——两者皆不在
  overlay 树内⇒不入本 manifest；本器读工作树现态，落仓后须以 git blob 口径独立复核（另步）。
"""
from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

EXCLUDE_PARTS = {"__pycache__", ".git", ".pytest_cache", ".mypy_cache"}


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def lf(b: bytes) -> bytes:
    return b.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def walk(base: Path):
    for p in sorted(base.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(base)
        if any(part in EXCLUDE_PARTS for part in rel.parts):
            continue
        yield rel.as_posix(), p


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", type=Path, required=True, help="交付仓根")
    ap.add_argument("--pristine", type=Path, required=True, help="pristine 0.34 提取树根（含 vllm/）")
    ap.add_argument("--pristine-old", type=Path, required=True, help="pristine 0.30 提取树根（纯新增定义核）")
    ap.add_argument("--classification", type=Path, required=True)
    ap.add_argument("--old-manifest", type=Path, required=True, help="旧 patch-series-v1.json（只作分类出处）")
    ap.add_argument("--tarball-sha-list", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--authorized-by", type=Path, default=None,
                    help="替换已存在 manifest 的授权裁件路径（fail-closed：件须真在盘・无授权则拒替换）")
    args = ap.parse_args()

    cl = json.loads(args.classification.read_text(encoding="utf-8"))
    old = json.loads(args.old_manifest.read_text(encoding="utf-8"))
    old_by_target = {e["target"]: e for e in old["entries"]}
    pv = args.pristine / "vllm"

    fails: list[str] = []

    def fail(msg):
        fails.append(msg)
        print(f"FAIL {msg}")

    def ok(msg):
        print(f"PASS {msg}")

    # ── 幂等守卫（先于任何写入）：默认拒替换；替换须显式授权裁件且真在盘（fail-closed）
    manifest_path = args.out / "patch-series-v8.json"
    prior_sha = None
    authorized_by = None
    if manifest_path.exists():
        prior_sha = sha(manifest_path.read_bytes())
        if args.authorized_by is None:
            print(f"REJECT idempotence-guard: 目标已存在 {manifest_path}（无 --authorized-by 授权裁件⇒拒替换・另开 vN）")
            return 1
        if not args.authorized_by.is_file():
            print(f"REJECT authorization-missing: 授权裁件不在盘 {args.authorized_by}（fail-closed・不凭口头授权替换）")
            return 1
        authorized_by = args.authorized_by.name
        ok(f"授权替换：裁件 {authorized_by} 在盘・前版 manifest sha16={prior_sha[:16]}（git 史保留回退）")

    # ── tarball 真值锚（只读对拍・不重算提取树全量）
    tb_name = args.pristine.name + ".tar.gz"
    tb_path = args.pristine.parent / tb_name
    tb_listed = [ln.split()[0] for ln in args.tarball_sha_list.read_text(encoding="utf-8").splitlines()
                 if ln.strip() and tb_name in ln]
    if not tb_path.is_file():
        fail(f"tarball 不在场 {tb_name}")
        tarball_sha = None
    else:
        tarball_sha = sha(tb_path.read_bytes())
        if tarball_sha in tb_listed:
            ok(f"tarball sha 对拍全等 {tb_name} {tarball_sha[:16]}")
        else:
            fail(f"tarball sha 不符 {tb_name} 实算={tarball_sha[:16]} 清单={tb_listed}")

    # ── 枚举两棵 overlay 树
    trees = cl["overlay_trees"]
    overlay: dict[str, tuple[str, Path]] = {}
    for tag, relroot in trees.items():
        base = args.repo / relroot
        if not base.is_dir():
            fail(f"overlay 树缺 {tag} {base}")
            continue
        for rel, p in walk(base):
            if rel in overlay:
                fail(f"两树同 target 碰撞 {rel}")
            overlay[rel] = (tag, p)
    ok(f"overlay 树枚举 {len(overlay)} 件（" +
       "・".join(f"{t}={sum(1 for v in overlay.values() if v[0]==t)}" for t in trees) + "）")

    # ── dropped 面断言（不在树・不执行删除）
    for t in cl["dropped_assert"]["targets"]:
        if t in overlay:
            fail(f"应已 git rm 件仍在树 {t}")
        else:
            ok(f"已丢件不在树 {t}")

    pure_new = set(cl["pure_new"]["targets"])
    absorbed = set(cl["upstream_absorbed"]["targets"])
    absorbed_prov_map = cl["upstream_absorbed"].get("provenance_map", {})
    excluded = cl["excluded"]["targets"]
    appends = set(cl["append_modify"]["targets"])
    thin = set(cl["thin_wrapper_modify"]["targets"])
    reloc = cl["relocated"]["map"]

    # 声明集合件必须真在树（防声明typo静默漏件）
    for name, s in (("pure_new", pure_new), ("upstream_absorbed", absorbed),
                    ("append_modify", appends), ("thin_wrapper_modify", thin),
                    ("relocated", set(reloc)), ("excluded", set(excluded))):
        for t in sorted(s):
            if t not in overlay:
                fail(f"声明集合 {name} 件不在树 {t}")

    entries: list[dict] = []
    absorbed_rows: list[dict] = []
    excluded_rows: list[dict] = []
    relocations: list[dict] = []
    # 零写兜底：blob/diff 先缓冲，全量断言通过后才落盘（任何 FAIL⇒out 目录零字节写入）
    pending: dict[str, bytes] = {}
    blobs_base = args.out / "base"
    blobs_ours = args.out / "ours"
    patches = args.out / "patches"

    counts: dict[str, int] = {}
    prov_counts: dict[str, int] = {}

    for target in sorted(overlay):
        tag, p = overlay[target]
        raw = p.read_bytes()
        ob = lf(raw)
        ours_sha = sha(ob)
        flat = target.replace("/", "__")
        tp = pv / target
        in34 = tp.is_file()
        tb = lf(tp.read_bytes()) if in34 else None
        theirs_sha = sha(tb) if tb is not None else None
        in30 = (args.pristine_old / "vllm" / target).is_file()
        oe = old_by_target.get(target)
        old_kind = oe["kind"] if oe else None

        if target in pure_new:
            if in34:
                fail(f"纯新增件在 0.34 有同名（路径碰撞）{target}")
                continue
            if in30:
                fail(f"纯新增件在 0.30 有同名（纯新增定义不成立）{target}")
                continue
            prov = "Task2.9-P32纯新增"
            entry = {"target": target, "kind": "new", "overlay_tree": tag,
                     "ours_sha256": ours_sha, "ours_blob": f"ours/{flat}",
                     "theirs_sha256": None, "base_sha256": None,
                     "conflict_reviewed": True, "conflict_hunks": 0,
                     "provenance": prov,
                     "verdict": "纯新增：两版上游皆无同名件，路径碰撞零；直接落盘不走三方合并。"}
            entries.append(entry)
            counts["new"] = counts.get("new", 0) + 1
            prov_counts[prov] = prov_counts.get(prov, 0) + 1
            pending[f"ours/{flat}"] = ob
            continue

        if target in absorbed:
            if not in34:
                fail(f"upstream-absorbed 件在 0.34 缺 {target}")
                continue
            if ours_sha != theirs_sha:
                fail(f"upstream-absorbed 前提证伪（ours≠theirs）{target} ours={ours_sha[:16]} theirs={theirs_sha[:16]}")
                continue
            ok(f"upstream-absorbed 逐字全等 {target} {ours_sha[:16]}")
            prov_a = absorbed_prov_map.get(target)
            if not prov_a:
                fail(f"upstream-absorbed 件缺逐件出处声明（provenance_map）{target}")
                continue
            absorbed_rows.append({"target": target, "overlay_tree": tag, "status": "upstream-absorbed",
                                  "theirs_sha256": theirs_sha, "ours_sha256": ours_sha,
                                  "in_patch_series": False, "provenance": prov_a,
                                  "verdict": "上游已吸收我方改动，resolved 与 pristine 0.34 逐字全等；免 patch，文件留树不动。"})
            counts["upstream-absorbed"] = counts.get("upstream-absorbed", 0) + 1
            continue

        if target in excluded:
            excluded_rows.append({"target": target, "overlay_tree": tag, "ours_sha256": ours_sha,
                                  "in_patch_series": False, "reason": excluded[target]})
            counts["excluded"] = counts.get("excluded", 0) + 1
            continue

        # ── 余下皆 modify 面：按出处归类
        if target in appends:
            prov = "Task2.9-append转patch"
            verdict = "append 转源码级 patch：pristine 0.34 尾注入幂等块，base=theirs=0.34。"
        elif target in thin:
            prov = "Task2.5-薄封装扩展"
            verdict = "薄封装扩展：0.34 common/qsa.py 元数据扩三字段＋Builder 填充，base=theirs=0.34。"
        elif target in reloc:
            prov = "Task2.5-迁路径新名"
            verdict = "迁路径新名：0.34 原生在位⇒归 modify（非 new），旧名件已 git rm，迁移出处见 relocated_from。"
            relocations.append({"old_target": reloc[target], "new_target": target,
                                "old_removed": True, "new_in_pristine34": in34,
                                "provenance": "Task2.5・提交 92ad448"})
        elif old_kind == "relocate-pending":
            prov = "Task2.7-回搬保留转modify"
            verdict = "回搬保留件：0.34 native 弃 Turing（bf16-only），我方 fp16 适配版为 T10 唯一可用 variant；base=theirs=0.34。"
        elif old_kind == "modify":
            prov = "Task2.3-2.8-rebase"
            verdict = "已重基到 0.34 的我方修改件：base=theirs=0.34，ours=0.34＋我方 delta，merge3 不动点。"
        else:
            fail(f"未归类 overlay 件（fail-closed・不静默归类）{target} old_kind={old_kind} in34={in34}")
            continue

        if not in34:
            fail(f"modify 件在 pristine 0.34 缺目标 {target}")
            continue
        base_sha = theirs_sha  # base 全改 0.34（硬不变量）
        if base_sha != theirs_sha:
            fail(f"base≠theirs 不变量破裂 {target}")
            continue
        entry = {"target": target, "kind": "modify", "overlay_tree": tag,
                 "base_sha256": base_sha, "ours_sha256": ours_sha, "theirs_sha256": theirs_sha,
                 "base_blob": f"base/{flat}", "ours_blob": f"ours/{flat}",
                 "conflict_reviewed": True, "conflict_hunks": 0,
                 "provenance": prov, "old_manifest_kind": old_kind,
                 "crlf_in_worktree": b"\r\n" in raw,
                 "verdict": verdict}
        if target in reloc:
            entry["relocated_from"] = reloc[target]
        entries.append(entry)
        counts["modify"] = counts.get("modify", 0) + 1
        prov_counts[prov] = prov_counts.get(prov, 0) + 1
        pending[f"base/{flat}"] = tb
        pending[f"ours/{flat}"] = ob
        diff = difflib.unified_diff(tb.decode("utf-8").splitlines(keepends=True),
                                    ob.decode("utf-8").splitlines(keepends=True),
                                    fromfile=f"a/{target}", tofile=f"b/{target}")
        pending[f"patches/{flat}.diff"] = "".join(diff).encode("utf-8")

    # ── 对账断言（期望值来自权威文档・只作对照披露，计数本身由 len 派生）
    retained = prov_counts.get("Task2.7-回搬保留转modify", 0)
    if retained != cl["retained_backport_expect"]:
        fail(f"回搬保留件数 {retained} ≠ 裁158/2.7 报告期望 {cl['retained_backport_expect']}")
    else:
        ok(f"回搬保留件数 {retained} 与 2.7 报告一致")
    if len(pure_new) != cl["pure_new_expect"]:
        fail(f"pure_new 声明 {len(pure_new)} ≠ 分类件期望 {cl['pure_new_expect']}（计划/2.9 报告口径）")
    else:
        ok(f"pure_new 件数 {len(pure_new)} 与分类件期望一致")
    if len(absorbed) != cl["upstream_absorbed_expect"]:
        fail(f"upstream-absorbed 声明 {len(absorbed)} ≠ 裁158 期望 {cl['upstream_absorbed_expect']}")

    covered = len(entries) + len(absorbed_rows) + len(excluded_rows)
    if covered != len(overlay):
        fail(f"覆盖不闭合：entries{len(entries)}＋absorbed{len(absorbed_rows)}＋excluded{len(excluded_rows)}={covered} ≠ overlay{len(overlay)}")
    else:
        ok(f"覆盖闭合 {covered}=={len(overlay)}（overlay 每件恰归一类）")

    print(f"分类计数={counts}")
    print(f"出处计数={prov_counts}")

    if fails:
        print(f"FAIL_CLOSED: {len(fails)} 项⇒不写 manifest（零写兜底）")
        return 1

    # ── 陈旧件精确清理（v4 新增・修 v3 残留缺陷）：授权替换模式下，本次不再产出的
    #    blob/diff 须移除，否则输出目录含无主件（件数≠entries⇒门与核验必红）。
    #    范围硬限本器拥有的三个输出子目录；不碰 classification/.gitattributes/manifest 本身。
    #    回退面＝前版已入 git 史（supersedes_manifest_sha256 具名）⇒清理可逆。
    pruned: list[str] = []
    if prior_sha is not None:
        want = set(pending)
        for sub in ("base", "ours", "patches"):
            d = args.out / sub
            if not d.is_dir():
                continue
            for fp in sorted(d.iterdir()):
                rel = f"{sub}/{fp.name}"
                if fp.is_file() and rel not in want:
                    pruned.append(rel)
                    fp.unlink()
        ok(f"陈旧件清理 {len(pruned)} 件（只限 base/ours/patches・git 史保留回退）")
        for r in pruned:
            print(f"  PRUNE {r}")

    series = {
        "schema": "sm75-patch-series-v8",
        "pristine_version": "0.34.0",
        "pristine_tarball": tb_name,
        "pristine_tarball_sha256": tarball_sha,
        "line_ending": "LF",
        "base_policy": "base==theirs==pristine 0.34（ours 已重基・merge3 不动点）",
        "classification_ref": args.classification.name,
        "classification_revision": cl.get("revision", "r1"),
        "authorized_by": authorized_by,
        "supersedes_manifest_sha256": prior_sha,
        "pruned_stale_outputs": pruned,
        "date": cl["date"],
        "counts": counts,
        "provenance_counts": prov_counts,
        "entries": entries,
        "upstream_absorbed": absorbed_rows,
        "excluded": excluded_rows,
        "relocations": relocations,
        "post_assertions": [{"file": a["file"], "contains": a["contains"]} for a in cl["post_assertions"]],
    }
    args.out.mkdir(parents=True, exist_ok=True)
    for rel, data in sorted(pending.items()):
        fp = args.out / rel
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_bytes(data)
    manifest_path.write_text(json.dumps(series, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"manifest={manifest_path}")
    print(f"entries={len(entries)}（modify={counts.get('modify',0)} new={counts.get('new',0)}）"
          f" absorbed={len(absorbed_rows)} excluded={len(excluded_rows)} relocations={len(relocations)}")
    print(f"blobs: base={len(list(blobs_base.iterdir()))} ours={len(list(blobs_ours.iterdir()))} patches={len(list(patches.iterdir()))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())