#!/usr/bin/env python3
"""Post-build gates, executed INSIDE the built image (CPU only).

Upstream release.py --verify seals 16 files including qsa.py; our TP8 gate
edits qsa.py on purpose, and r27win post-seal steps edit qsa_prefill_sm75.py
and kv_cache_planning.py, so this gate re-verifies the sealed set minus those
three (each covered by explicit assertions below) and adds the fork-specific
assertions (TP8 marker, HC wiring, engine-lite, panel, sidecar entry, gated
package entry point).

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

EXEMPT = {
    "vllm/models/qwen4_exp/nvidia/qsa.py",
    "vllm/models/qwen4_exp/nvidia/ops/qsa.py",
    "vllm/models/qwen4_exp/nvidia/ops/qsa_prefill_sm75.py",
    "vllm/v1/core/kv_cache_planning.py",
    "vllm/v1/sm75_kv_report.py",
}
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

    # ---- r26cfg: model-profile config pack + E4 batch-sharded sampling thin layer
    cfg_py = site / "vllm_sm75/config.py"
    check(cfg_py.is_file(), "config-pack-module")
    for pname in ("qwen4_exp-tp8.json", "qwen4_exp-tp4.json", "default.json"):
        pfile = site / "vllm_sm75/profiles" / pname
        ok = pfile.is_file()
        if ok:
            try:
                body = json.loads(pfile.read_text(encoding="utf-8"))
                ok = isinstance(body, dict) and body.get("id") == pname[:-5]
            except Exception:
                ok = False
        check(ok, "config-profile:" + pname)
    cfg_smoke = subprocess.run(
        ["python3", "-c",
         "import os; "
         "os.environ['VLLM_SM75_CONFIG']='{\"version\":1,\"profile\":\"off\"}'; "
         "from vllm_sm75 import config; "
         "r=config.resolve(None); "
         "assert r and r['profile_id']=='off', r; "
         "print('SM75_CONFIG_SMOKE_OK', r['profile_id'])"],
        capture_output=True, text=True, timeout=120)
    check(cfg_smoke.returncode == 0 and "SM75_CONFIG_SMOKE_OK" in cfg_smoke.stdout,
          "config-pack-import-smoke")
    model_py = (site / "vllm/models/qwen4_exp/nvidia/model.py").read_text()
    check("def compute_logits_local" in model_py, "e4-compute-logits-local")
    vllm_cfg_py = (site / "vllm/config/vllm.py").read_text()
    check("SM75_E4_BSS_VLLM" in vllm_cfg_py
          and 'VLLM_SM75_BATCH_SHARDED_SAMPLING' in vllm_cfg_py
          and "not current_platform.is_device_capability(75)" in vllm_cfg_py,
          "e4-sm75-bss-gate")
    wb_py = (site / "vllm/v1/worker/worker_base.py").read_text()
    core_py = (site / "vllm/v1/engine/core.py").read_text()
    au_py = (site / "vllm/engine/arg_utils.py").read_text()
    check("SM75_CONFIG_HOOK_APPLIED" in wb_py, "config-hook-worker")
    check("SM75_CONFIG_HOOK_APPLIED" in core_py, "config-hook-core")
    check("SM75_CONFIG_HOOK_APPLIED" in au_py, "config-hook-argutils")

    # ---- r27win: FP8_WINDOWS gates adapted to DCP2|DCP4 + KV memory gate switch
    check("decode_context_parallel_size in (2, 4)" in qsa, "r27win-qsa-builder-gate")
    check("self.dcp_world_size in (2, 4) and index_group is None and head_size == 256" in qsa,
          "r27win-qsa-impl-gate")
    check("decode_context_parallel_size == 2" not in qsa, "r27win-qsa-old-builder-gate-gone")
    check("self.dcp_world_size == 2" not in qsa, "r27win-qsa-old-impl-gate-gone")
    check(qsa.count("self.dcp_world_size != 2") == 0, "r28nvfp4-nvfp4-dcp2-gates-gone")
    check("SM75_FP8_WINDOWS_ACTIVE" in qsa, "r27win-fp8w-active-log")
    # ---- r33dcdc3: NVFP4 KV unlock on the FP8-weights base (TP4/8, DCP2/4,
    #      FP16, no speculation constraint; check_views DCP-general)
    check("num_heads * self.dcp_world_size not in (4, 8)" in qsa, "r28nvfp4-hard-gate")
    check("self.dcp_world_size not in (2, 4) or valid_counts is not None" in qsa,
          "r28nvfp4-attend-gate")
    check("SM75 NVFP4 QSA requires TP4/PCP1/DCP2" not in qsa, "r28nvfp4-old-hard-gate-gone")
    ops_qsa = site / "vllm/models/qwen4_exp/nvidia/ops/qsa.py"
    ops_qsa_text = ops_qsa.read_text() if ops_qsa.is_file() else ""
    check("dcp_world_size in (2, 4)" in ops_qsa_text, "r28nvfp4-warmup-assert")
    check("dcp_world_size == 2" not in ops_qsa_text, "r28nvfp4-old-warmup-assert-gone")
    kv_report = site / "vllm/v1/sm75_kv_report.py"
    kv_report_text = kv_report.read_text() if kv_report.is_file() else ""
    check("expected_peers" in kv_report_text, "r28nvfp4-kv-report-peers")
    check("bad_draft" in kv_report_text, "r28nvfp4-kv-report-counts")
    check("isinstance(spec, MambaSpec)" in kv_report_text, "r28nvfp4-kv-report-mamba-state")
    check("from vllm.v1.kv_cache_interface import MambaSpec" in kv_report_text,
          "r28nvfp4-kv-report-mamba-import")
    check("rank // 2 * 2" not in kv_report_text
          and "Expected all ten compressed QSA owners" not in kv_report_text,
          "r28nvfp4-old-check-views-gone")
    qsa_prefill = (site / "vllm/models/qwen4_exp/nvidia/ops/qsa_prefill_sm75.py").read_text()
    check("dcp_world_size not in (2, 4)" in qsa_prefill, "r27win-prefill-dcp-gate")
    check("dcp_world_size != 2" not in qsa_prefill, "r27win-old-prefill-gate-gone")
    kv_plan = (site / "vllm/v1/core/kv_cache_planning.py").read_text()
    check("VLLM_SM75_SKIP_KV_MEMORY_CHECK" in kv_plan, "r27win-kvmem-switch-env")
    check("SM75_KV_MEMORY_CHECK_SKIPPED" in kv_plan, "r27win-kvmem-switch-log")
    # ---- r30c09: C09 thin layer (DCP FI AG/RS, env-gated default off)
    c09_mod = site / "vllm/distributed/device_communicators/flashinfer_pcie_ipc_dcp_ag_rs.py"
    check(c09_mod.is_file(), "c09-module-file")
    cc_txt = (site / "vllm/distributed/device_communicators/cuda_communicator.py").read_text()
    ps_txt = (site / "vllm/distributed/parallel_state.py").read_text()
    kw_txt = (site / "vllm/model_executor/warmup/kernel_warmup.py").read_text()
    check(cc_txt.count('os.getenv("VLLM_SM75_DCP_FI_AGRS", "0") == "1"') == 1,
          "c09-cc-env-default-off")
    check(cc_txt.count("self.fi_pcie_ipc_dcp_ag_rs = None") == 2, "c09-cc-field-and-destroy")
    check(cc_txt.count("FlashInferPcieIpcDcpAgRs(") == 1, "c09-cc-construct")
    check(cc_txt.count("fi_dcp_agrs.try_all_gather(input_, dim)") == 1, "c09-cc-ag-hook")
    check(cc_txt.count("fi_dcp_agrs.try_reduce_scatter(input_, dim)") == 1,
          "c09-cc-rs-hook")
    check(ps_txt.count("maybe_fi_dcp_agrs_context") == 3, "c09-ps-capture-context")
    check(ps_txt.count("_DCP.graph_capture(context)") == 1, "c09-ps-global-capture")
    check(kw_txt.count("warmup_dcp_fi_agrs(worker)") == 1, "c09-kw-warmup-hook")
    # ---- r31panel: panel-sidecar/test port robustness (delay+retry supervisor, SQL stale cleanup,
    #      DSH env-first probe; engine scripts env-first verified at build step 10g)
    sc_txt = Path("/opt/vllm-sm75/panel-sidecar.py").read_text()
    check("def console_supervisor(" in sc_txt, "r31panel-sidecar-supervisor-fn")
    check("PANEL_PORT_BUSY" in sc_txt, "r31panel-sidecar-log-busy")
    check("PANEL_STARTED attempt=" in sc_txt, "r31panel-sidecar-log-started")
    check("PANEL_START_FAILED" in sc_txt, "r31panel-sidecar-log-failed")
    check('"SM75_ENGINE_PORT": port' in sc_txt, "r31panel-sidecar-engine-port-export")
    check("SUPERVISOR_FLAG" in sc_txt, "r31panel-sidecar-flag")
    ot_txt = (Path("/opt/sm75-workbench/console") / "original-tests.mjs").read_text()
    check("sqlResetScript" in ot_txt and "sqlAlignScript" in ot_txt, "r31panel-sql-scripts")
    check("data-sm75-sql-reset" in ot_txt and "data-sm75-sql-align" in ot_txt,
          "r31panel-sql-markers")
    check("sql_llm_benchmark_saved_configs" in ot_txt, "r31panel-sql-storage-key")
    check("prefix+'/model/v1/chat/completions'" in ot_txt, "r31panel-same-origin-endpoint")
    check("sqlOpenaiUrl=this.external?prefix" in ot_txt, "r31panel-sql-still-relative")
    # RT-P2 D2 (Q10 甲): external speedtest injects the ABSOLUTE engine URL (httpx
    # backend cannot use relative); SQL keeps the same-origin relative form.
    check(ot_txt.count("this.engineUrl+'/v1/chat/completions'") == 2,
          "rtpanelv2-absolute-url-twice:%d" % ot_txt.count("this.engineUrl+'/v1/chat/completions'"))
    check("const openaiUrl=this.external?this.engineUrl+'/v1/chat/completions'" in ot_txt,
          "rtpanelv2-speedtest-openaiurl-absolute")
    check("const openaiUrl=this.external?prefix" not in ot_txt,
          "rtpanelv2-no-relative-speedtest-url")
    check("'http://'+ip+':8000/v1/chat/completions'" in ot_txt,
          "rtpanelv2-nonexternal-unchanged")
    check("m.value!==want" in ot_txt, "r31panel-sql-model-overwrite")
    sa_txt = (Path("/opt/sm75-workbench/console") / "standalone.mjs").read_text()
    check("engineBaseFromEnv" in sa_txt, "r31panel-dsh-env-first")
    check("(?:172|10|192\\.168)" in sa_txt, "r31panel-dsh-regex-widened")
    # ---- r30warm: SM75 warmup thin layer (first-request JIT coverage, env-gated)
    we_mod = site / "vllm/model_executor/warmup/sm75_warmup_ext.py"
    check(we_mod.is_file(), "r30warm-module-file")
    mr_txt = (site / "vllm/v1/worker/gpu/model_runner.py").read_text()
    qt_txt = (site / "vllm/model_executor/warmup/qwen_triton_warmup.py").read_text()
    qsa_txt = (site / "vllm/models/qwen4_exp/nvidia/ops/qsa.py").read_text()
    check(mr_txt.count('os.getenv("VLLM_SM75_WARMUP_EXT", "1") == "1"') == 1,
          "r30warm-mr-topk-gate")
    check(qt_txt.count('os.getenv("VLLM_SM75_WARMUP_EXT_FUSED", "1") == "1"') == 1,
          "r30warm-qt-fused-gate")
    check(qsa_txt.count("valid_counts_stride = 1\n") == 1, "r30warm-qsa-vc-dcp")
    check(kw_txt.count("sm75_warmup_ext(worker)") == 1, "r30warm-kw-hook")
    check("def sm75_warmup_ext(worker)" in we_mod.read_text(), "r30warm-module-fn")
    # ---- r33wmma: C11 WMMA paged QSA prefill thin layer (env-gated default off)
    ops_dir = site / "vllm/models/qwen4_exp/nvidia/ops"
    wmma_so = ops_dir / "qwen4_sm75_qsa_paged.so"
    check(wmma_so.is_file(), "r33wmma-so-file")
    if wmma_so.is_file():
        wmma_elf = subprocess.check_output(["cuobjdump", "--list-elf", wmma_so], text=True)
        wmma_arch = set(re.findall(r"sm_\d+[af]?", wmma_elf))
        check(wmma_arch == {"sm_75"}, "r33wmma-so-sm75-only:%s" % wmma_arch)
    wmma_py = ops_dir / "qsa_sm75_paged.py"
    wmma_py_txt = wmma_py.read_text() if wmma_py.is_file() else ""
    check(wmma_py.is_file() and 'device="cpu"' not in wmma_py_txt, "r33wmma-paged-py-file")
    check('def launch_paged_wmma(' in wmma_py_txt and "from . import qwen4_sm75_qsa_paged" in wmma_py_txt,
          "r33wmma-paged-py-markers")
    check(qsa_txt.count('os.environ.get("VLLM_SM75_QSA_ATTN_CUDA", "0") == "1"') == 1,
          "r33wmma-qsa-env-default-off")
    check("want_wmma" in qsa_txt and "launch_paged_wmma" in qsa_txt, "r33wmma-qsa-markers")
    check(qsa_txt.count("if not use_wmma:") == 1, "r33wmma-qsa-triton-guard")
    if "VLLM_SM75_QSA_ATTN_DECODE" in qsa_txt:
        # ---- r33decode: C3/C09b decode WMMA unlock + _fp8_lut warmup (env-gated)
        check(qsa_txt.count("VLLM_SM75_QSA_ATTN_DECODE") == 1, "r33decode-qsa-env-default-off")
        check(qsa_txt.count("and use_prefill_config\n") == 0, "r33decode-qsa-prefill-gate-replaced")
        check(qsa_txt.count(
            '            or os.environ.get("VLLM_SM75_QSA_ATTN_DECODE", "0") == "1"\n') == 1,
            "r33decode-qsa-decode-or-gate")
        nqsa_txt = (site / "vllm/models/qwen4_exp/nvidia/qsa.py").read_text()
        check(nqsa_txt.count("from .ops.qsa_sm75_paged import _fp8_lut") == 1,
              "r33decode-nqsa-lut-import")
        check(nqsa_txt.count("_fp8_lut(") == 1, "r33decode-nqsa-lut-call-once")
        check(nqsa_txt.count("self.impl.nvfp4") >= 1, "r33decode-nqsa-lut-nvfp4-flag")
        check(nqsa_txt.count('os.environ.get("VLLM_SM75_QSA_ATTN_DECODE", "0") == "1"') == 1,
              "r33decode-nqsa-warmup-decode-gate")
    else:
        check(qsa_txt.count("and use_prefill_config\n") == 1, "r33wmma-qsa-prefill-only-gate")
    # ---- r33decff: C5 fused fragments thin layer (env-gated default off)
    ff_path = site / "vllm/model_executor/layers/sm75_fused_fragments.py"
    ff_txt = ff_path.read_text() if ff_path.is_file() else ""
    check(ff_path.is_file(), "r33decff-fused-fragments-file")
    check(ff_txt.count('ENV_VAR = "VLLM_SM75_FUSED_FRAGMENTS"') == 1,
          "r33decff-fused-fragments-env-default-off")
    check("def sm75_packed_qkv_split(" in ff_txt and "def sm75_pack_ba(" in ff_txt,
          "r33decff-fused-fragments-kernels")
    gdn_path = site / "vllm/model_executor/layers/mamba/gdn/qwen_gdn_linear_attn.py"
    gdn_txt = gdn_path.read_text() if gdn_path.is_file() else ""
    check(gdn_txt.count("from vllm.model_executor.layers.sm75_fused_fragments import") == 1,
          "r33decff-gdn-import")
    check(gdn_txt.count("sm75_packed_qkv_split(") >= 1, "r33decff-gdn-packed-qkv-split")
    check(gdn_txt.count("sm75_pack_ba(") >= 2, "r33decff-gdn-pack-ba-both-branches")
    # ---- r33dcdc: C4 direct DCP thin layer (env-gated default off)
    dcp_so = ops_dir / "qwen4_sm75_dcp_direct_fp32.so"
    check(dcp_so.is_file(), "r33dcdc-direct-dcp-so-file")
    if dcp_so.is_file():
        dcp_elf = subprocess.check_output(["cuobjdump", "--list-elf", dcp_so], text=True)
        dcp_arch = set(re.findall(r"sm_\d+[af]?", dcp_elf))
        check(dcp_arch == {"sm_75"}, "r33dcdc-direct-dcp-so-sm75-only:%s" % dcp_arch)
    dcp_py = ops_dir / "qsa_direct_dcp_fp32.py"
    dcp_py_txt = dcp_py.read_text() if dcp_py.is_file() else ""
    check(dcp_py.is_file(), "r33dcdc-direct-dcp-py-file")
    check(dcp_py_txt.count('_LIBRARY = "qwen4_sm75_dcp_direct_fp32.so"') == 1,
          "r33dcdc-direct-dcp-py-library")
    nqsa_dcp_txt = (site / "vllm/models/qwen4_exp/nvidia/qsa.py").read_text()
    check(nqsa_dcp_txt.count("VLLM_SM75_DIRECT_DCP") == 1, "r33dcdc-direct-dcp-env-default-off")
    check(nqsa_dcp_txt.count('os.environ.get("VLLM_SM75_DIRECT_DCP", "0") == "1"') == 1,
          "r33dcdc-direct-dcp-env-gate")
    check(nqsa_dcp_txt.count("workspace.lse_reduce(") == 1, "r33dcdc-direct-dcp-lse-reduce")
    check(nqsa_dcp_txt.count("merged = cp_lse_ag_out_rs(") == 1, "r33dcdc-direct-dcp-fallback")
    check(nqsa_dcp_txt.count("direct_sm75_dcp_workspace") == 3, "r33dcdc-direct-dcp-workspace-attr")
    check(nqsa_dcp_txt.count("from .ops.qsa_direct_dcp_fp32 import get_fp32_workspace") == 1,
          "r33dcdc-direct-dcp-import")
    check("partial_out.dtype == torch.float32" in nqsa_dcp_txt, "r33dcdc-direct-dcp-fp32-guard")
    check("sm75_config" not in nqsa_dcp_txt and "sm75_p2p_ok" not in nqsa_dcp_txt,
          "r33dcdc-direct-dcp-no-sm75-config")
    check(len(nqsa_dcp_txt.splitlines()) == 1585, "r33dcdc-direct-dcp-qsa-lines")
    check(nqsa_dcp_txt.count("SM75 QSA direct DCP%d merge, %d rows (max=%d).") == 1,
          "r33dcdc2-direct-dcp-log-format")
    # ---- r33dcdc3: N6 fix A - SM75_NVFP4_MAX_LOCAL gate on non-fp8 prefill path
    check("SM75_NVFP4_MAX_LOCAL" in qsa_prefill, "r34nvfp4-maxlocal-decl")
    check("if (not fp8) and _MODE != \"fa2\" and _NLIM > 0:" in qsa_prefill,
          "r34nvfp4-maxlocal-gate")
    check(qsa_prefill.count("local_length(global_seq, dcp_world_size, 0, interleave_size) > _NLIM") == 1,
          "r34nvfp4-maxlocal-rank0-len")
    # ---- r33df2: DF2 deep adaptation thin layer (gate v2 + spec metrics n+1)
    model_cfg_txt = (site / "vllm/model_executor/models/config.py").read_text()
    check(model_cfg_txt.count("VLLM_SM75_QWEN4_DFLASH") == 3, "r33df2-gate-config-dflash-env3")
    check(model_cfg_txt.count("VLLM_SM75_HCSP_SHAPED") == 1, "r33df2-gate-config-hcsp-shaped")
    check(model_py.count("VLLM_SM75_QWEN4_DFLASH") == 2, "r33df2-gate-model-dflash-env2")
    check('raise ValueError("DFlash2 capture requires PP1 and replicated HC streams")' in model_py,
          "r33df2-gate-model-pp1-guard-kept")
    spec_metrics_txt = (site / "vllm/v1/spec_decode/metrics.py").read_text()
    check(spec_metrics_txt.count("num_verified_tokens_per_pos=[0] * (num_spec_tokens + 1),") == 1,
          "r33df2-spec-metrics-verified-n1")
    check(spec_metrics_txt.count("num_accepted_tokens_per_pos=[0] * num_spec_tokens,") == 1
          and spec_metrics_txt.count("num_draft_tokens_per_pos=[0] * num_spec_tokens,") == 1,
          "r33df2-spec-metrics-accepted-draft-unchanged")
    # ---- r33df3: DF2 P1 - env-gated interleave attr on Qwen4ExpQSAImpl
    check(nqsa_dcp_txt.count("supports_mtp_with_cp_non_trivial_interleave_size") == 1,
          "r33df3-interleave-attr-once")
    check(("supports_mtp_with_cp_non_trivial_interleave_size = (\n"
           '        os.environ.get("VLLM_SM75_QWEN4_DFLASH", "0") == "1"\n'
           "    )\n") in nqsa_dcp_txt, "r33df3-interleave-attr-env-gated")
    tp8_path = site / "vllm_sm75/profiles/qwen4_exp-tp8.json"
    if tp8_path.is_file():
        tp8 = json.loads(tp8_path.read_text(encoding="utf-8"))
        check(tp8.get("launch", {}).get("decode_context_parallel_size") == 4,
              "r27win-tp8-launch-dcp4")
        check(sorted(tp8.get("params", {}).get("gemv_m1_plans", {})) == sorted([
            "1536x2048", "8x2048", "2176x2048", "128x2048",
            "2048x64", "1x2048", "256x2048"]), "r27win-tp8-gemv7")
    else:
        check(False, "r27win-tp8-profile-missing")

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
    check(dshv == "0.3.0-rc.4", "dsh-version:" + dshv)
    import duckdb
    check(duckdb.__version__ == "1.5.6", "duckdb-version:" + duckdb.__version__)
    sqlroot = Path("/opt/sm75-workbench/extensions/sql")
    check((sqlroot / "tables/Sales.csv").is_file(), "sql-assets")
    row = duckdb.connect().execute(
        "SELECT count(*) FROM read_csv_auto(?)", [str(sqlroot / "tables/Sales.csv")]
    ).fetchone()
    check(row and row[0] > 0, "sql-smoke:%s" % (row,))
    # r33df4: SQL benchmark upgraded to d580a09d with sm75 patches re-applied
    sql_html = (sqlroot / "sql_benchmark.html").read_text(encoding="utf-8")
    check("sm75-finalanswer" in sql_html, "r33df4-sql-sm75-finalanswer")
    check('id="api-reasoning-effort"' in sql_html, "r33df4-sql-reasoning-effort")
    sql_runner = (console / "sql-benchmark-runner.mjs").read_text(encoding="utf-8")
    check("0,null,null,cfg.timeout*1000" in sql_runner, "r33df4-sql-runner-14-arg")
    sql_manifest = json.loads((sqlroot / "manifest.json").read_text(encoding="utf-8"))
    check(str(sql_manifest.get("commit", "")).startswith("d580a09d"),
          "r33df4-sql-manifest-commit:" + str(sql_manifest.get("commit", "<none>")))
    # r33df4: SQL page reasoning_effort options aligned to Qwen4 value set (low/high/xhigh; OFF via chat_template_kwargs)
    check('value="xhigh"' in sql_html, "r33df4-sql-reasoning-effort-xhigh")
    check("reasoningEffort === 'off'" in sql_html and "enable_thinking: false" in sql_html,
          "r33df4-sql-reasoning-off-chat-template-kwargs")
    check('value="none"' not in sql_html and 'value="medium"' not in sql_html
          and 'value="max"' not in sql_html, "r33df4-sql-reasoning-old-options-removed")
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
        check(json.loads(fc_pkg.read_text()).get("engines", {}).get("dsh") == "^0.3.0-rc.4",
              "firecrawl-engines-dsh")
    mu_pkg = Path("/opt/sm75-workbench/dsh-seed/plugins/dsh-mineru/package.json")
    check(mu_pkg.is_file(), "mineru-plugin")
    if mu_pkg.is_file():
        check(json.loads(mu_pkg.read_text()).get("peerDependencies", {}).get("@deepseek-ai/dsh-tools")
              == "0.3.0-rc.4", "mineru-peer-dsh-tools")
    fc_js = Path("/opt/sm75-workbench/dsh-seed/plugins/dsh-firecrawl/index.js")
    if fc_js.is_file():
        body = fc_js.read_text()
        check("v0/scrape" not in body and "v1/map" not in body, "firecrawl-endpoints-v2")
    for tgz_name in ("dsh-firecrawl-1.2.0.tgz", "dsh-mineru-1.0.0.tgz"):
        tgz = Path("/opt/sm75-workbench/dsh-seed/plugins-pkg") / tgz_name
        check(tgz.is_file(), "seed-pkg-" + tgz_name)
    sums = Path("/opt/sm75-workbench/dsh-seed/plugins-pkg/SHA256SUMS")
    check(sums.is_file(), "seed-pkg-sums")
    if sums.is_file():
        for line in sums.read_text().splitlines():
            digest, name = line.split()
            tgz = sums.parent / name
            ok = tgz.is_file() and hashlib.sha256(tgz.read_bytes()).hexdigest() == digest
            check(ok, "seed-pkg-sha-" + name)
    seed_mjs = console / "dsh-seed.mjs"
    check(seed_mjs.is_file() and "plugin" in seed_mjs.read_text() and "plugins-pkg" in seed_mjs.read_text(),
          "dsh-seed-standard-install")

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
                     "/tmp/payload", "/tmp/opt", "/tmp/opt2", "/tmp/opt3", "/tmp/opt4",
                     "/tmp/opt6", "/tmp/opt7", "/tmp/opt8", "/tmp/opt9", "/tmp/opt10", "/tmp/opt11", "/tmp/opt12", "/tmp/opt13", "/tmp/opt14", "/tmp/opt15", "/tmp/opt16", "/tmp/apply_main_sm75.py", "/tmp/mk_out_diff.py"):
        check(not Path(leftover).exists(), "tmp-clean:" + leftover)
    git_dirs = subprocess.run(
        ["find", "/", "-xdev", "-name", ".git", "-type", "d"],
        capture_output=True, text=True).stdout.split()
    check(not git_dirs, "no-git-dirs:%d" % len(git_dirs))

    print("GATE_SUMMARY fails=%d" % len(FAILS))
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
