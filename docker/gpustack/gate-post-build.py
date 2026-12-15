#!/usr/bin/env python3
"""Post-build gates, executed INSIDE the built image (CPU only).

Upstream release.py --verify seals 16 files including qsa.py; our TP8 gate
edits qsa.py on purpose, so this gate re-verifies the sealed set minus qsa.py
and adds the fork-specific assertions (TP8 marker, HC wiring, engine-lite,
panel, sidecar entry, gated package entry point).

Usage: python3 gate-post-build.py <engine_sha256_path>
"""
import hashlib
import importlib.metadata as md
import json
import os
import re
import subprocess
import sys
from pathlib import Path

EXEMPT = {"vllm/models/qwen4_exp/nvidia/qsa.py"}
FAILS = []


def check(cond, label):
    state = "OK" if cond else "FAIL"
    print("GATE_%s %s" % (state, label))
    if not cond:
        FAILS.append(label)


def main() -> int:
    site = Path(md.distribution("vllm").locate_file(""))

    check(md.version("vllm") == "0.35.0", "vllm-0.35.0")
    check(md.version("flashinfer-python") == "0.7.6.post1", "flashinfer-python")
    check(md.version("flashinfer-cubin") == "0.7.6.post1", "flashinfer-cubin")

    records = Path(sys.argv[1]).read_text().splitlines()
    check(len(records) == 16, "engine.sha256-16-records")
    for record in records:
        digest, rel = record.split()
        if rel in EXEMPT:
            continue
        data = (site / rel).read_bytes()
        check(hashlib.sha256(data).hexdigest() == digest, "sealed:" + rel)

    out = subprocess.check_output(
        ["cuobjdump", "--list-elf", site / "flash_qla_legacy_gdn.so"], text=True)
    arch = set(re.findall(r"sm_\d+[af]?", out))
    check(arch == {"sm_75"}, "flashqla-sm75-only:%s" % arch)

    qsa = (site / "vllm/models/qwen4_exp/nvidia/qsa.py").read_text()
    check("SM75 TP8 GEOMETRY" in qsa, "tp8-marker")
    check("num_heads in (2, 4)" in (site / "vllm/models/qwen4_exp/nvidia/ops/qsa_indexer.py").read_text(), "tp8-indexer-gate")

    hc = site / "vllm/models/qwen4_exp/nvidia"
    check((hc / "hc_fusion.py").is_file(), "hc-fusion-file")
    check((hc / "hc_up_fusion.py").is_file(), "hc-up-file")
    check((hc / "hc_gemv_next.py").is_file(), "hc-gemv-file")
    wire = (hc / "hyperconnection.py").read_text()
    check("try_fused_down" in wire and "try_fused_up" in wire and "install_hc_candidate" in wire, "hc-wiring")
    check('os.environ.get("VLLM_SM75_HC_FUSION", "0")' in (hc / "hc_fusion.py").read_text(), "hc-default-off")

    instr = site / "vllm/entrypoints/serve/instrumentator"
    check((instr / "monitor.py").is_file(), "monitor-file")
    check((instr / "dashboard.html").is_file(), "dashboard-file")
    check((site / "vllm/v1/core/sched/scheduler_sm75.py").is_file(), "scheduler-file")
    check("attach_monitor_router" in (instr / "metrics.py").read_text(), "metrics-mount")
    check("set_speculative_decoding" in (site / "vllm/v1/engine/core.py").read_text(), "core-hook")
    check("set_speculative_decoding" in (site / "vllm/v1/engine/async_llm.py").read_text(), "async-hook")

    check((site / "vllm_sm75/__init__.py").is_file(), "vllm_sm75-pkg")
    ep = site / "vllm_sm75-0.1.0.dist-info/entry_points.txt"
    check(ep.is_file() and "vllm.general_plugins" in ep.read_text(), "vllm_sm75-entrypoint")

    sidecar = Path("/opt/vllm-sm75/panel-sidecar.py")
    check(sidecar.is_file(), "sidecar")
    check(Path("/opt/vllm-sm75/templates/qwen38-next-high-compat.jinja").is_file(), "chat-template")
    console = Path("/opt/sm75-workbench/console")
    check((console / "server.mjs").is_file(), "console-server")
    app = (console / "public/app.js").read_text()
    check("sidebarOwnsTheme" in app, "theme-toggle-fix")
    check("position:static;margin:8px 12px" in app, "theme-sidebar-branch")
    check("#nativeRestart{color:var(--ink)!important}" in app, "restart-contrast-fix")
    check((Path("/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js")).is_file(), "dsh-runtime")
    check(Path("/opt/sm75-workbench/benchlocal-native/catalog.json").is_file(), "benchlocal-catalog")
    dshv = json.loads(Path("/opt/harness/node_modules/@deepseek-ai/dsh/package.json").read_text())["version"]
    check(dshv == "0.2.3-alpha.4", "dsh-version:" + dshv)
    import duckdb
    check(duckdb.__version__ == "1.5.6", "duckdb-version:" + duckdb.__version__)
    sqlroot = Path("/opt/sm75-workbench/extensions/sql")
    check((sqlroot / "tables/Sales.csv").is_file(), "sql-assets")
    row = duckdb.connect().execute(
        "SELECT count(*) FROM read_csv_auto(?)", [str(sqlroot / "tables/Sales.csv")]
    ).fetchone()
    check(row and row[0] > 0, "sql-smoke:%s" % (row,))
    check(Path("/usr/local/bin/node").is_file(), "node-bin")
    node_v = subprocess.check_output(["/usr/local/bin/node", "-v"], text=True).strip()
    # Panel line ships node from the pinned node:24-bookworm-slim image
    # (v24.22.3); upstream Ultra's v24.24.0 tarball is a different provenance.
    check(node_v.startswith("v24."), "node-version:" + node_v)

    fc_pkg = Path("/opt/sm75-workbench/dsh-seed/plugins/dsh-firecrawl/package.json")
    check(fc_pkg.is_file(), "firecrawl-plugin")
    if fc_pkg.is_file():
        ver = json.loads(fc_pkg.read_text())["version"]
        check(ver >= "1.2.0", "firecrawl-version:" + ver)
    fc_js = Path("/opt/sm75-workbench/dsh-seed/plugins/dsh-firecrawl/index.js")
    if fc_js.is_file():
        body = fc_js.read_text()
        check("v0/scrape" not in body and "v1/map" not in body, "firecrawl-endpoints-v2")

    leaks = subprocess.run(
        ["grep", "-rIl", "file:///out", "/opt/harness/node_modules/@deepseek-ai", "/opt/sm75-workbench/console"],
        capture_output=True, text=True).stdout.split()
    check(not leaks, "no-out-path-leak:%d" % len(leaks))
    smoke = subprocess.run(
        ["/usr/local/bin/node", "--input-type=module", "-e",
         "import('file:///opt/harness/node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js')"
         ".then(()=>{console.log('LLM_IMPORT_OK')})"
         ".catch((e)=>{console.error(String(e&&e.stack||e));process.exit(1)})"],
        capture_output=True, text=True, timeout=180)
    check(smoke.returncode == 0 and "LLM_IMPORT_OK" in smoke.stdout, "llm-pi-ai-import")
    check(os.environ.get("SM75_VERSION", "").startswith("v0.1.7-cn-r"),
          "sm75-version-env:" + os.environ.get("SM75_VERSION", "<unset>"))

    for leftover in ("/tmp/flashqla-sm75", "/tmp/patches", "/tmp/hc", "/tmp/engine_lite",
                     "/tmp/payload", "/tmp/apply_main_sm75.py", "/tmp/mk_out_diff.py"):
        check(not Path(leftover).exists(), "tmp-clean:" + leftover)
    git_dirs = subprocess.run(
        ["find", "/", "-xdev", "-name", ".git", "-type", "d"],
        capture_output=True, text=True).stdout.split()
    check(not git_dirs, "no-git-dirs:%d" % len(git_dirs))

    print("GATE_SUMMARY fails=%d" % len(FAILS))
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
