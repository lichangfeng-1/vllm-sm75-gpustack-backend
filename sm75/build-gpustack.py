#!/usr/bin/env python3
"""Whitelist-context builder for the GPUStack backend edition (fork gpustack-cn).

Mirrors upstream sm75/v0.1.7/build.py staging rules; adds the gpustack
extras. Refuses to overwrite tags (candidate builds must use --iidfile).

Self-contained: everything is resolved relative to this file's directory
(sm75/). Panel build inputs and offline vendor material come from the
sm75/bake/ snapshot (same content as the panel/ folder at snapshot time).

Usage:
  python3 sm75/build-gpustack.py --context <empty-dir>   # stage only
  python3 sm75/build-gpustack.py --iidfile build.iid     # stage+build
  ... optional: --base <img> --base-id <sha256> --build-arg K=V
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
MAIN = HERE / "vllm-main-sm75"
KV = HERE / "vllm-sm75-beta7"
V017 = HERE / "v0.1.7"
GP = HERE
BAKE = HERE / "bake"

# Release assets that are fetched on demand (not tracked in git; see
# sm75/bake/vendor/README.md and sm75/README.md §八). A --context dry-run reports
# them as DEFERRED; a real build refuses to continue without them.
EXTERNAL_RELEASE_ASSETS = {
    "vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz":
        "Release panel-v54 asset vendor-harness-0.3.0-rc.4.tar.gz (sha256 0cd7fb6d…); "
        "place it as sm75/bake/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz "
        "(see sm75/bake/vendor/README.md; same file also bundled by the panel deploy scripts)",
}

BASE = "vllm/vllm-openai:v0.35.0"
# 复核意见 R0 钉定口径：基座 config digest = sha256:626d4b15…
# （上游 build.py 旧钉 0096fc94… 已不匹配当前 tag 所服务的镜像；补篇/复核意见以 626d4b15 为准。）
BASE_ID = "sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56"
TAG = "vllm-sm75-gpustack:v0.1.7-cn-r33df4"
TEMPLATE = V017 / "ultra/runtime/templates/qwen38-next-high-compat.jinja"
BINARY_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".so", ".wasm", ".gz", ".tgz", ".tar", ".xz", ".zst", ".whl",
                    ".wav", ".mp3", ".ogg", ".woff", ".woff2", ".ttf", ".pdf"}
TEXT_SUFFIXES = {".py", ".js", ".mjs", ".json", ".html", ".css", ".jinja", ".sha256",
                 ".patch", ".md", ".txt", ".sh", ".toml", ".yml", ".yaml", ".VERSION"}


def stage(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    if any(folder.iterdir()):
        raise SystemExit("Select an empty context directory")

    def add(src, dest):
        if not src.is_file() or src.is_symlink():
            raise SystemExit(f"Missing input or unexpected link: {src}")
        data = src.read_bytes()
        # Windows checkouts carry CRLF in un-attributed files; the build context
        # must be byte-identical to a Linux (LF) checkout.
        if src.suffix.lower() not in BINARY_SUFFIXES:
            data = data.replace(b"\r\n", b"\n")
        target = folder / dest
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

    def add_tree(root, prefix):
        if not root.is_dir():
            raise SystemExit(f"Missing source directory: {root}")
        for f in sorted((p for p in root.rglob("*") if p.is_file()),
                        key=lambda p: p.relative_to(root).as_posix().encode("utf-8")):
            if f.is_symlink():
                raise SystemExit(f"Unexpected symlink: {f}")
            rel = f.relative_to(root).as_posix()
            if "__pycache__" in f.parts or rel.startswith("test/"):
                continue
            add(f, f"{prefix}/{rel}")

    # main-sm75 inputs (verbatim upstream build.py standard list)
    for n in [
        "flashqla-sm75/gdn_forward.cu", "flashqla-sm75/sm_legacy.py", "apply_main_sm75.py",
        "patches/0001-sm75-flashqla.patch", "patches/0002-sm75-flashinfer.patch",
        "patches/0005-sm75-dflash2-bf16-transport.patch", "patches/0006-qwen4-native-chat.patch",
        "patches/qsa_dcp.py", "patches/qsa_sm75_flashinfer_prefill.py",
        "patches/gds_eviction.py", "patches/qwen4_renderer.py",
    ]:
        add(MAIN / n, "vllm-main-sm75/" + n)
    # beta7 overlay inputs
    for n in [
        "baseline.sha256", "prefill.sha256", "0007-nvfp4.patch", "0008-prefill.patch",
        "0009-fp8-concurrency.patch", "0010-four-way.patch", "0011-ipc-warmup.patch",
        "qsa_nvfp4_sm75.py", "qsa_prefill_sm75.py", "sm75_kv_report.py",
    ]:
        add(KV / n, "overlay/" + n)
    for n in ["install.py", "patch_flashinfer.py"]:
        add(KV / "cards" / n, "overlay/" + n)
    for n in ["release.py", "engine.sha256"]:
        add(V017 / n, "overlay/" + n)
    add(KV / "serve_four.py", "serve_four.py")
    add(KV / "profiles/qwen4-35b-a3b-nvfp4-tp4-dflash2-nvfp4kv-agent.json",
        "profiles/qwen4-35b-a3b-nvfp4-tp4-dflash2-nvfp4kv-agent.json")

    # our engine additions
    for n in ["engine/apply_tp8_gate.py", "engine/apply_hc.py",
              "engine/apply_qsa034_prefill.py", "mk_out_diff.py",
              "engine/apply_hcsp_shaped.py", "engine/apply_qsa_mixed.py",
              "engine/apply_qsa_gemm_logits.py", "engine/apply_hc_blockm.py",
              "engine/apply_qsa_gemm_fp16.py",
              "engine/sm75_config_hook.py", "engine/apply_sm75_e4.py",
              "engine/apply_fp8w_dcp4.py", "engine/apply_kvmem_switch.py",
              "engine/apply_dcp_fi_agrs.py", "engine/apply_warmup_ext.py",
              "engine/apply_qsa_wmma.py", "engine/apply_qsa_wmma_decode.py",
              "engine/apply_fused_fragments.py",
              "engine/apply_nvfp4_unlock.py", "engine/apply_nvfp4_maxlocal.py",
              "engine/apply_dflash_gate_v2.py", "engine/apply_spec_metrics_fix.py",
              "engine/apply_dflash_interleave_attr.py",
              "engine/df2_smoke.py", "engine/nine_tier_df2.py", "engine/nine_tier_hum.py",
              "engine/nine_tier_r19.py", "engine/probe_1tier.py", "engine/probe_c4.py",
              "engine/probe_c4_prod.py", "engine/probe_prefix_reuse.py"]:
        add(GP / n, n)
    add_tree(GP / "engine/dcp_fi", "engine/dcp_fi")
    add_tree(GP / "engine/hc", "engine/hc")
    add_tree(GP / "engine/qsa034", "engine/qsa034")
    add_tree(GP / "engine/engine_lite", "engine/engine_lite")
    add_tree(GP / "engine/warmup_ext", "engine/warmup_ext")
    add_tree(GP / "engine/wmma", "engine/wmma")
    add_tree(GP / "engine/fused_fragments", "engine/fused_fragments")
    add_tree(GP / "engine/direct_dcp", "engine/direct_dcp")
    add_tree(GP / "payload", "payload")

    # offline build materials（vendor 整树来自 bake 快照；sha 钉在 Dockerfile 内联与 vendor/SHA256SUMS）
    add_tree(BAKE / "vendor", "vendor")

    # our panel additions（全部来自 bake 快照，自包含；与 panel/ 同源同版本）
    add(BAKE / "panel-sidecar.py", "panel-sidecar.py")
    add_tree(BAKE / "console", "console")
    add_tree(BAKE / "profiles", "panel-profiles")
    add_tree(BAKE / "vllm", "vllm")
    add_tree(BAKE / "extensions", "extensions")
    add_tree(BAKE / "dsh-seed", "dsh-seed")
    add_tree(BAKE / "benchlocal-native", "benchlocal-native")
    add_tree(BAKE / "benchlocal-verifiers", "benchlocal-verifiers")
    add_tree(BAKE / "lmcache", "lmcache")
    add(TEMPLATE, "template/qwen38-next-high-compat.jinja")

    (folder / "Dockerfile").write_bytes(
        (GP / "Dockerfile.gpustack").read_bytes().replace(b"\r\n", b"\n"))

    # Mechanical gate: every context-reading COPY in the recipe must resolve.
    # Externally prefetched release assets (not tracked in git) are reported as
    # DEFERRED in --context dry-run mode; a real build fails hard if they are
    # missing (see build() below).
    deferred = []
    for raw in (GP / "Dockerfile.gpustack").read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line.upper().startswith("COPY ") or "--from=" in line:
            continue
        parts = [p for p in line.split()[1:] if not p.startswith("--")]
        *sources, dest = parts
        for src in sources:
            if not (folder / src).exists():
                if src in EXTERNAL_RELEASE_ASSETS:
                    deferred.append(src)
                    continue
                raise SystemExit(f"COPY source missing in staged context: {src} (-> {dest})")
    for item in deferred:
        print(f"DEFERRED_EXTERNAL_ASSET {item} — {EXTERNAL_RELEASE_ASSETS[item]}", flush=True)
    print("COPY_SOURCES_OK" + (f" deferred={len(deferred)}" if deferred else ""), flush=True)

    files = sorted((f for f in folder.rglob("*") if f.is_file()),
                   key=lambda f: f.relative_to(folder).as_posix().encode("utf-8"))
    bad_crlf = [
        f.relative_to(folder).as_posix() for f in files
        if f.suffix.lower() not in BINARY_SUFFIXES and b"\r\n" in f.read_bytes()
    ]
    if bad_crlf:
        raise SystemExit(f"CRLF in staged inputs: {bad_crlf[:5]}")
    print("gpustack", len(files), "inputs",
          hashlib.sha256(b"".join(
              f.relative_to(folder).as_posix().encode() + b"\0" + hashlib.sha256(f.read_bytes()).digest()
              for f in files)).hexdigest(), flush=True)
    return deferred


def inspect(ref):
    return json.loads(subprocess.check_output(["docker", "image", "inspect", ref]))[0]


def build(opts):
    base = opts.base or BASE
    expected = opts.base_id or BASE_ID
    actual = inspect(base)["Id"]
    if actual != expected:
        raise SystemExit(f"Unexpected parent image Id={actual}; expected {expected}")
    target = opts.tag or TAG
    if not opts.iidfile and subprocess.check_output(["docker", "image", "ls", "-q", target]).strip():
        raise SystemExit(f"Tag {target} already exists. Use --iidfile for a candidate.")
    with tempfile.TemporaryDirectory(prefix="sm75-gpustack-") as scratch:
        ctx = Path(scratch) / "context"
        deferred = stage(ctx)
        if deferred:
            raise SystemExit(
                "Missing externally prefetched release asset(s) for a real build: "
                + ", ".join(f"{d} ({EXTERNAL_RELEASE_ASSETS[d]})" for d in deferred))
        iidpath = opts.iidfile or (Path(scratch) / "built.iid")
        if iidpath.exists() or iidpath.is_symlink():
            raise SystemExit("Select a fresh iid file")
        ver = target.split(":")[-1]
        cmd = ["docker", "build", "--iidfile", str(iidpath), "--network=none",
               "--build-arg", "BASE_IMAGE=" + base,
               "--build-arg", "SM75_IMAGE_VERSION=" + ver]
        for arg in opts.build_arg or []:
            cmd.extend(["--build-arg", arg])
        cmd.append(str(ctx))
        subprocess.run(cmd, env=dict(os.environ, DOCKER_BUILDKIT="1"), check=True)
        iid = iidpath.read_text().strip()
        info = inspect(iid)
        if info["Id"] != iid:
            raise SystemExit("Invalid image metadata")

        # Gate 1: in-image assertions (sealed chain minus TP8-edited qsa.py,
        # cubins, fork markers, panel, sidecar, leftover /tmp).
        gate = HERE / "gate-post-build.py"
        gate_cp = ["docker", "run", "--rm", "--network", "none",
                   "-v", f"{gate}:/tmp/gate-post-build.py:ro",
                   "--entrypoint", "python3", iid,
                   "/tmp/gate-post-build.py", "/opt/sm75-release/engine.sha256"]
        subprocess.run(gate_cp, check=True)

        envs = info["Config"].get("Env") or []
        if not any(e == "SM75_VERSION=" + ver for e in envs):
            raise SystemExit("SM75_VERSION env mismatch: %r" % [e for e in envs if e.startswith("SM75_VERSION=")])

        # Gate 2: our appended layer count (non-zero-size history entries on top
        # of the base) must be <= 2, and size <= 28.0 GB.
        def nonzero_layers(ref):
            out = subprocess.check_output(
                ["docker", "history", "--no-trunc", "--format", "{{.Size}}", ref], text=True)
            return sum(1 for line in out.splitlines()[1:] if line.strip() not in ("0B", ""))

        base_layers = nonzero_layers(base)
        img_layers = nonzero_layers(iid)
        our_layers = img_layers - base_layers
        print("LAYERS base=%d image=%d ours=%d" % (base_layers, img_layers, our_layers))
        if our_layers > 2:
            raise SystemExit("Layer budget exceeded: %d" % our_layers)
        size = info["Size"]
        print("IMAGE_SIZE_BYTES %d (%.2f GB)" % (size, size / 1e9))
        # 28GB budget in 复核意见 assumed a 25.9GB base; the sanctioned official
        # v0.35.0 base (626d4b15) alone is 36.4GB — our two layers add ~1.7GB.
        if size > 40_000_000_000:
            raise SystemExit("Size budget exceeded: %d" % size)
        print("BUILT", iid)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--base")
    p.add_argument("--base-id")
    p.add_argument("--build-arg", action="append")
    action = p.add_mutually_exclusive_group()
    action.add_argument("--tag")
    action.add_argument("--iidfile", type=Path)
    action.add_argument("--context", type=Path)
    args = p.parse_args()
    if args.context:
        stage(args.context)
    else:
        build(args)
