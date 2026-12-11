"""行48 恢复 routine 测试（AB1 其余脚本派生单・新增件）。

判据源：plan v7 §3.1（:431-473）／§3.2（:475-499）／§3.3（:501-540）／§3.4（:542-583）；
派生源＝restore-row26-20261115-v4.sh（只读）＋row26-inner/row26-start.py（API 通道先例）。
★P0-3 核心：期望值一律从恢复点现读派生・硬常量命中 0（AST/grep 双证由验收仪器另跑）。
  本件以 perturb 臂（六组值故意改数）证派生真实性：工具若写死真值，perturb 臂必红。
"""
import os
_ARCHIVE_ROOT = os.environ.get("SM75_ARCHIVE_ROOT", "/nonexistent-archive（设置 SM75_ARCHIVE_ROOT 以运行内部治理件）")
import ast
import csv
import io
import json
import pathlib
import subprocess
import sys

import pytest

from tests.row48_test_utils import (MODEL_ID_ROW, PAUSE_ID, RUN_DIGEST, SHM,
                                    TAG_ORIGINAL, TOP_MOUNTS, build_restore_point)
from tools import hc_tp_restore_row48 as rs

VERIFY_V2 = pathlib.Path(
    f"{_ARCHIVE_ROOT}/20261117-AB1plan退修/"
    "verify-restore-行48-20261117-v2.py")


@pytest.fixture
def rp(tmp_path):
    return rs.RestorePoint(build_restore_point(tmp_path / "rp"))


@pytest.fixture
def rp_perturb(tmp_path):
    return rs.RestorePoint(build_restore_point(tmp_path / "rp-p", perturb=True))


# ── 期望值派生（正控＝真值臂・负控＝perturb 臂须跟随恢复点） ──

def test_derives_backend_version_and_image_name(rp):
    assert rp.backend_version() == "0.1.7-sm75.1-final-v1-custom"
    assert rp.image_name() is None


def test_derives_replicas_state_merged_string(rp):
    assert rp.replicas_state() == "1/1/running"


def test_derives_param_count_from_restore_point(rp, rp_perturb):
    assert len(rp.backend_parameters()) == 25
    assert rp.backend_parameters()[-1] == "--max-model-len=262144"
    # perturb 臂末项不同 ⇒ 证逐字派生非硬编码
    assert rp_perturb.backend_parameters()[-1] == "--max-model-len=131072"


def test_derives_env_key_set_and_count(rp, rp_perturb):
    assert len(rp.env()) == 46
    assert len(rp_perturb.env()) == 45


def test_derives_port_live_value_not_hardcoded(rp, rp_perturb):
    assert rp.port() == 40001
    assert rp_perturb.port() == 40009


def test_derives_kv_and_concurrency(rp, rp_perturb):
    assert rp.kv_tokens() == 339110
    assert rp.concurrency() == pytest.approx(1.29)
    assert rp_perturb.kv_tokens() == 123456
    assert rp_perturb.concurrency() == pytest.approx(2.75)


def test_derives_container_env_key_count(rp, rp_perturb):
    assert rp.container_env_key_count() == 80
    assert rp_perturb.container_env_key_count() == 79


def test_derives_mem_baseline_eight_cards(rp, rp_perturb):
    assert rp.mem_baseline_mib() == [15102] * 8
    assert rp_perturb.mem_baseline_mib() == [14000] * 8


def test_derives_row_ids(rp, rp_perturb):
    assert rp.row_ids() == [4, 11, 26, 34, 37, 47, 48]
    assert rp_perturb.row_ids() == [4, 11, 26, 34, 37, 48, 51]


def test_derives_digest_and_tag(rp):
    assert rp.run_identity()["Image"] == RUN_DIGEST
    assert rp.image_tag() == TAG_ORIGINAL


def test_derives_source_four_columns(rp):
    assert rp.source_columns() == {
        "source": "MODEL_SCOPE", "local_path": None,
        "model_scope_model_id": MODEL_ID_ROW, "huggingface_repo_id": None}


def test_derives_argv(rp):
    argv = rp.argv()
    assert "serve" in argv
    assert argv[-1] == "--max-model-len=262144"


# ── 缺件 fail-closed（不得回退硬编码・≥2 负控） ──

@pytest.mark.parametrize("missing", ["row48-整档.json", "03-端口.txt",
                                     "24-引擎KV与并发.txt", "20-行列表.txt",
                                     "21-pause容器形态.txt", "12-ShmSize.json",
                                     "11c-挂载-顶层Mounts.json", "05-容器身份.txt"])
def test_missing_sealed_file_raises_not_fallback(tmp_path, missing):
    rp = rs.RestorePoint(build_restore_point(tmp_path / "rp", omit=[missing]))
    with pytest.raises(rs.RestorePointError):
        rp.expectations()


def test_empty_sealed_file_raises(tmp_path):
    d = build_restore_point(tmp_path / "rp")
    (d / "03-端口.txt").write_text("", encoding="utf-8")
    with pytest.raises(rs.RestorePointError):
        rs.RestorePoint(d).port()


def test_non_numeric_port_raises(tmp_path):
    d = build_restore_point(tmp_path / "rp")
    (d / "03-端口.txt").write_text("PORT=abc\n", encoding="utf-8")
    with pytest.raises(rs.RestorePointError):
        rs.RestorePoint(d).port()


def test_pause_missing_key_raises(tmp_path):
    d = build_restore_point(tmp_path / "rp")
    txt = (d / "21-pause容器形态.txt").read_text(encoding="utf-8")
    (d / "21-pause容器形态.txt").write_text(
        txt.replace("IpcMode=shareable\n", ""), encoding="utf-8")
    with pytest.raises(rs.RestorePointError):
        rs.RestorePoint(d).pause_form()


def test_pause_empty_value_raises(tmp_path):
    d = build_restore_point(tmp_path / "rp")
    txt = (d / "21-pause容器形态.txt").read_text(encoding="utf-8")
    (d / "21-pause容器形态.txt").write_text(
        txt.replace("ShmSize=%d" % SHM, "ShmSize="), encoding="utf-8")
    with pytest.raises(rs.RestorePointError):
        rs.RestorePoint(d).pause_form()


# ── 容器形态（pause 六项・MOUNTS 口径・新 Id 不写死） ──

def test_pause_form_six_keys_derived(rp):
    f = rp.pause_form()
    assert f["NetworkMode"] == "host"
    assert f["IpcMode"] == "shareable"
    assert f["ShmSize"] == SHM
    assert f["RestartPolicy"] == "no"
    assert f["Runtime"] == "runc"
    assert f["Image"] == "sha256:e9622b01071c38e4fe1ca9822a3841feab630ae13ff5ad7f540f73771e56ae86"


def test_mounts_take_top_level_not_binds(rp):
    # plan v7 §3.2.6：Binds=null 是取字段口径错⇒只取 Binds 会恢复丢权重
    assert rp.mounts() == TOP_MOUNTS
    assert rp.binds_raw() == "null"


def test_empty_top_mounts_raises_fail_closed(tmp_path):
    d = build_restore_point(tmp_path / "rp")
    (d / "11c-挂载-顶层Mounts.json").write_text("[]\n", encoding="utf-8")
    with pytest.raises(rs.RestorePointError):
        rs.RestorePoint(d).mounts()


def test_build_pause_cmd_uses_sealed_form_not_hardcode(rp):
    cmd = rs.build_pause_cmd(rp, "new-pause")
    assert cmd[0] == "docker" and cmd[1] == "run"
    assert "--network=host" in cmd
    assert "--ipc=shareable" in cmd
    assert "--shm-size=%d" % SHM in cmd
    assert "--restart=no" in cmd
    assert "--runtime=runc" in cmd
    assert rp.pause_form()["Image"] in cmd
    assert PAUSE_ID not in cmd          # 旧 Id 不得出现在新建命令


def test_build_run_cmd_references_new_pause_id(rp):
    new_id = "f" * 64
    cmd = rs.build_run_cmd(rp, "new-run", new_id)
    assert "--network=container:%s" % new_id in cmd
    assert "--ipc=container:%s" % new_id in cmd
    assert "--runtime=nvidia" in cmd
    assert "--restart=no" in cmd
    assert PAUSE_ID not in cmd          # ★不得写死旧 Id
    assert "--mount=type=bind,source=/data/gpustack-data-stage2," \
           "destination=/var/lib/gpustack" in " ".join(cmd) or \
           "-v /data/gpustack-data-stage2:/var/lib/gpustack" in " ".join(cmd)


def test_build_run_cmd_mount_is_rw(rp):
    cmd = rs.build_run_cmd(rp, "new-run", "a" * 64)
    joined = " ".join(cmd)
    assert ":ro" not in joined          # 权重挂载须 RW（plan v7 §3.2.1）


def test_restart_policy_no_preserved_both_containers(rp):
    assert rp.pause_form()["RestartPolicy"] == "no"
    assert rp.run_identity()["RestartPolicy"] == "no"
    assert "--restart=no" in rs.build_pause_cmd(rp, "p")
    assert "--restart=no" in rs.build_run_cmd(rp, "r", "b" * 64)


@pytest.mark.parametrize("drift", ["always", "unless-stopped"])
def test_restart_policy_drift_is_rejected(rp, drift):
    actual = dict(rp.run_identity())
    actual["RestartPolicy"] = drift
    ok, why = rs.check_restart_policy(actual["RestartPolicy"],
                                      rp.run_identity()["RestartPolicy"])
    assert ok is False
    assert drift in why


def test_restart_policy_same_no_is_accepted(rp):
    ok, _ = rs.check_restart_policy("no", "no")
    assert ok is True


# ── API 整档派生（先例 row26-start.py MODE=restore） ──

def test_api_payload_derived_from_whole_row(rp):
    p = rs.derive_api_payload(rp)
    assert p["replicas"] == 1
    assert p["backend_version"] == rp.backend_version()
    assert p["backend_parameters"] == rp.backend_parameters()
    assert p["env"] == rp.env()
    # ★B-new9 口径分层（裁73§二）：**写行层** payload 出 API 小写；**报告层**仍比 DB 大写原值。
    #   原断言 p["source"]=="MODEL_SCOPE" 钉的是写行层⇒按新口径改钉 "model_scope"，
    #   并**另加**报告层断言（判据只增不减：两层各自钉死，负控证两口径不混）。
    assert p["source"] == "model_scope"
    assert rp.source_columns()["source"] == "MODEL_SCOPE"
    assert p["local_path"] is None


def test_api_payload_excludes_not_settable(rp):
    p = rs.derive_api_payload(rp)
    for k in rs.NOT_SETTABLE:
        assert k not in p


def test_api_payload_follows_perturbed_restore_point(rp_perturb):
    p = rs.derive_api_payload(rp_perturb)
    assert p["backend_parameters"][-1] == "--max-model-len=131072"
    assert len(p["env"]) == 45


# ── 回退原源命令（据采集脚本:98/102-105 原值・只读核合） ──

def test_rollback_commands_are_four_readonly_psql(rp):
    cmds = rs.rollback_source_commands(rp)
    assert len(cmds) == 4
    for c in cmds:
        assert c[0] == "docker"
        assert "psql" in c
        assert "-c" in c
        sql = c[c.index("-c") + 1]
        assert sql.strip().lower().startswith("select")
        assert "where id=48" in sql
    joined = " ".join(" ".join(c) for c in cmds)
    assert "source::text" in joined
    assert "coalesce(local_path,'<NULL>')" in joined
    assert "coalesce(model_scope_model_id,'<NULL>')" in joined
    assert "coalesce(huggingface_repo_id,'<NULL>')" in joined


def test_rollback_expected_four_lines_verbatim(rp):
    assert rs.rollback_expected_lines(rp) == [
        "source=MODEL_SCOPE",
        "local_path=<NULL>",
        "model_scope_model_id=%s" % MODEL_ID_ROW,
        "huggingface_repo_id=<NULL>",
    ]


def test_rollback_expected_lines_follow_restore_point(tmp_path):
    d = build_restore_point(tmp_path / "rp")
    base = json.loads((d / "row48-整档.json").read_text(encoding="utf-8"))
    base["local_path"] = "/data/gpustack-data-stage2/cache/model_scope/x"
    (d / "row48-整档.json").write_text(json.dumps(base), encoding="utf-8")
    lines = rs.rollback_expected_lines(rs.RestorePoint(d))
    assert lines[1] == "local_path=/data/gpustack-data-stage2/cache/model_scope/x"


def test_rollback_check_compares_two_readings(rp):
    want = rs.rollback_expected_lines(rp)
    assert rs.rollback_check(want, want) is True
    bad = list(want)
    bad[1] = "local_path=/somewhere/else"
    assert rs.rollback_check(bad, want) is False


def test_rollback_check_rejects_missing_reading(rp):
    want = rs.rollback_expected_lines(rp)
    assert rs.rollback_check(want[:3], want) is False


# ── verify 全档全绿门（项数从仪器件派生・不写死数字） ──

def test_expected_verify_items_derived_from_instrument_ast():
    # ★B-new1 同批同步：原钉 v2＝23（弱仪器）⇒改钉执行期权威 v3＝24。
    #   判据未弱化且更强：正控仍证「项数由 AST 现读派生」，另加负控证弱仪器被下限拒绝。
    assert rs.expected_verify_items(VERIFY_V3) == 24
    with pytest.raises(rs.RestorePointError):
        rs.expected_verify_items(VERIFY_V2)


def test_expected_verify_items_counts_item_calls_not_lines(tmp_path):
    # ★B-new1 同批同步：原用 3 项假仪器（低于新下限会被拒）⇒改 24 项；
    #   判别力保留且更强：24 个调用排在 12 行（每行两个）＋注释里的伪 item( 不得计数。
    p = tmp_path / "fake_verify.py"
    calls = ["item(%d, 'i%d', True)" % (i, i) for i in range(1, 25)]
    body = "def item(n, name, ok, detail=''):\n    pass\n"
    lines = ["# item(99, '伪', True) 注释不得计数\n"]
    lines += ["%s; %s\n" % (calls[i], calls[i + 1]) for i in range(0, 24, 2)]
    p.write_text(body + "".join(lines), encoding="utf-8")
    assert rs.expected_verify_items(p) == 24
    assert len(p.read_text(encoding="utf-8").splitlines()) != 24, \
        "行数恰等项数⇒本臂失去「数调用非数行」判别力"


def test_parse_verify_results_reads_green_red():
    text = (" 1. backend_version                        GREEN x\n"
            " 2. image_name                             RED y\n")
    got = rs.parse_verify_results(text)
    assert got == [(1, "backend_version", True), (2, "image_name", False)]


def test_verify_all_green_positive():
    text = "".join("%2d. item%-36d GREEN\n" % (i, i) for i in range(1, 24))
    ok, why = rs.verify_all_green(0, text, 23)
    assert ok is True, why


def test_verify_all_green_rejects_nonzero_rc():
    text = "".join("%2d. item%-36d GREEN\n" % (i, i) for i in range(1, 24))
    ok, _ = rs.verify_all_green(1, text, 23)
    assert ok is False


def test_verify_all_green_rejects_any_red():
    lines = ["%2d. item%-36d GREEN\n" % (i, i) for i in range(1, 24)]
    lines[16] = "%2d. item%-36d RED\n" % (17, 17)
    ok, why = rs.verify_all_green(0, "".join(lines), 23)
    assert ok is False
    assert "17" in why


def test_verify_all_green_rejects_item_count_shortfall():
    text = "".join("%2d. item%-36d GREEN\n" % (i, i) for i in range(1, 23))
    ok, why = rs.verify_all_green(0, text, 23)
    assert ok is False
    assert "22" in why or "项数" in why


def test_verify_all_green_rejects_empty_output():
    ok, _ = rs.verify_all_green(0, "", 23)
    assert ok is False


# ── GPU 前置门与残留清理（资源归零） ──

def test_gpu_gate_passes_when_zero():
    assert rs.gpu_gate_ok(0) is True


def test_gpu_gate_rejects_residual_memory():
    assert rs.gpu_gate_ok(15102) is False
    assert rs.gpu_gate_ok(2000) is False


def test_residual_victims_only_probe_containers():
    names = ["probe-hc-abc", "probe-hc-def",
             "EXP-swift15-qwen3.8-flash-next-w4a16-autoround-jdchq-run-0",
             "sm75-gpustack-server-v231", "searxng-v4"]
    got = rs.residual_victims(names)
    assert got == ["probe-hc-abc", "probe-hc-def"]


def test_residual_victims_never_touches_in_service():
    names = ["EXP-swift15-x-run-0", "sm75-gpustack-worker-v231"]
    assert rs.residual_victims(names) == []


# ── 任一红即恢复・不等期末 ──

def test_restore_trigger_fires_on_any_red_before_window_end():
    assert rs.restore_trigger(red_items=["第17项"], dog_fired=False,
                              window_end=False) is True


def test_restore_trigger_fires_on_dog_hard_stop():
    assert rs.restore_trigger(red_items=[], dog_fired=True,
                              window_end=False) is True


def test_restore_trigger_not_fired_when_all_green_mid_window():
    assert rs.restore_trigger(red_items=[], dog_fired=False,
                              window_end=False) is False


def test_restore_trigger_fires_at_window_end_for_final_restore():
    assert rs.restore_trigger(red_items=[], dog_fired=False,
                              window_end=True) is True


# ── Restorer 端到端（注入假 shell・不连服务器） ──

class FakeShell:
    # ★B-new1 同批同步：默认合成读数由 23 项改 **24 项**（执行期权威 v3 全档项数）。
    #   只改这一处默认值；各案显式传 verify_items 的臂（22/23/24）逐字未动。
    def __init__(self, mem_max=0, verify_rc=0, verify_items=24, replicas="1/1"):
        self.calls = []
        self.mem_max = mem_max
        self.verify_rc = verify_rc
        self.verify_items = verify_items
        self.replicas = replicas
        self.containers = ["probe-hc-x", "sm75-gpustack-server-v231"]
        self.stdin_seen = None

    def run(self, argv, timeout=120, input=None):
        self.calls.append(list(argv))
        self.stdin_seen = input
        joined = " ".join(argv)
        if "memory.used" in joined:
            return "\n".join([str(self.mem_max)] * 8), "", 0
        if "ps" in argv and "--format" in joined:
            return "\n".join(self.containers), "", 0
        if argv[:2] == ["docker", "rm"]:
            self.containers = [c for c in self.containers if c != argv[-1]]
            if not any(c.startswith("probe-hc-") for c in self.containers):
                self.mem_max = 0
            return "", "", 0
        if "verify-restore" in joined:
            text = "".join("%2d. item%-36d GREEN\n" % (i, i)
                           for i in range(1, self.verify_items + 1))
            return text, "", self.verify_rc
        if "replicas||'/'||ready_replicas" in joined:
            return self.replicas, "", 0
        if "(ports->0)" in joined:
            return "40001", "", 0
        return "", "", 0

    def http_ok(self, port):
        return True


def make_restorer(tmp_path, rp, shell, **kw):
    kw.setdefault("lock_timeout_s", 0.3)     # 测试须收窄・生产默认 600s 会无界等待
    return rs.Restorer(rp=rp, shell=shell, verify_path=VERIFY_V3,
                       workdir=tmp_path / "out", sleeper=lambda s: None,
                       clock=lambda: 1000, **kw)


def test_restorer_green_path_calls_verify_and_returns_zero(tmp_path, rp):
    sh = FakeShell()
    r = make_restorer(tmp_path, rp, sh)
    assert r.run() == 0
    joined = [" ".join(c) for c in sh.calls]
    assert any("verify-restore" in j for j in joined)
    assert (tmp_path / "out" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_GREEN"


def test_restorer_cleans_residual_probe_containers_first(tmp_path, rp):
    sh = FakeShell(mem_max=15102, replicas="0/0")
    r = make_restorer(tmp_path, rp, sh, gpu_retries=2)
    r.run()
    rms = [c for c in sh.calls if c[:2] == ["docker", "rm"]]
    assert any("probe-hc-x" in c for c in rms)
    assert not any("sm75-gpustack-server-v231" in c for c in rms)


def test_restorer_red_when_verify_nonzero(tmp_path, rp):
    sh = FakeShell(verify_rc=1)
    r = make_restorer(tmp_path, rp, sh)
    assert r.run() != 0
    assert (tmp_path / "out" / "ALERT-恢复验收红.txt").exists()


def test_restorer_red_when_verify_item_count_short(tmp_path, rp):
    sh = FakeShell(verify_items=22)
    r = make_restorer(tmp_path, rp, sh)
    assert r.run() != 0


def test_restorer_red_when_gpu_gate_never_clears(tmp_path, rp):
    sh = FakeShell(mem_max=15102, replicas="0/0")
    sh.containers = ["sm75-gpustack-server-v231"]     # 无探针可清⇒显存被别人占
    r = make_restorer(tmp_path, rp, sh, gpu_retries=2)
    assert r.run() != 0
    assert (tmp_path / "out" / "ALERT-恢复需人工.txt").exists()
    assert not any("verify-restore" in " ".join(c) for c in sh.calls)


def test_restorer_alert_names_rollback_commands(tmp_path, rp):
    sh = FakeShell(verify_rc=1)
    r = make_restorer(tmp_path, rp, sh)
    r.run()
    alert = (tmp_path / "out" / "ALERT-恢复验收红.txt").read_text(encoding="utf-8")
    assert "local_path" in alert
    assert "select" in alert


def test_restorer_is_idempotent_when_already_up(tmp_path, rp):
    sh = FakeShell()
    r = make_restorer(tmp_path, rp, sh)
    assert r.run() == 0
    puts = [c for c in sh.calls if "PUT" in " ".join(c)]
    assert puts == []          # 已 1/1 ⇒ 只验收不写行（幂等）


def test_restorer_writes_row_when_not_up(tmp_path, rp):
    class DownShell(FakeShell):
        def run(self, argv, timeout=120, input=None):
            joined = " ".join(argv)
            if "replicas||'/'||ready_replicas" in joined:
                self.calls.append(list(argv))
                return "0/0", "", 0
            return super().run(argv, timeout, input)

    sh = DownShell()
    r = make_restorer(tmp_path, rp, sh)
    r.run()
    assert any("put_model" in " ".join(c) or "PUT" in " ".join(c)
               for c in sh.calls)


def test_restorer_holds_restore_lock(tmp_path, rp):
    from tools import hc_tp_watchdog_row48 as wd
    sh = FakeShell()
    r = make_restorer(tmp_path, rp, sh)
    (tmp_path / "out").mkdir(parents=True, exist_ok=True)
    holder = wd.FileLock(tmp_path / "out" / "restore.lock", timeout_s=1)
    holder.acquire()
    try:
        with pytest.raises(wd.LockTimeout):
            r.run()
    finally:
        holder.release()


def test_restorer_refreshes_heartbeat_during_wait(tmp_path, rp):
    sh = FakeShell()
    r = make_restorer(tmp_path, rp, sh)
    r.run()
    assert r.hb_refresh_count >= 1
    assert (tmp_path / "out" / "window-heartbeat.txt").exists()


# ── P0-9 帽自洽：恢复段内部 timeout 须与帽表v3 §二 650＝500+150 对齐 ──

def test_restore_segment_budget_matches_cap_table():
    assert rs.RESTORE_SEGMENT_S == 650
    assert rs.RESTORE_UP_S == 500
    assert rs.RESTORE_VERIFY_S == 150
    assert rs.RESTORE_UP_S + rs.RESTORE_VERIFY_S == rs.RESTORE_SEGMENT_S


def test_restorer_defaults_are_cap_aligned(tmp_path, rp):
    r = make_restorer(tmp_path, rp, FakeShell())
    assert r.restore_up_s == rs.RESTORE_UP_S
    assert r.verify_s == rs.RESTORE_VERIFY_S


def test_restorer_rejects_budget_over_cap(tmp_path, rp):
    with pytest.raises(ValueError):
        make_restorer(tmp_path, rp, FakeShell(), restore_up_s=600, verify_s=150)


def test_restorer_rejects_verify_budget_over_cap(tmp_path, rp):
    with pytest.raises(ValueError):
        make_restorer(tmp_path, rp, FakeShell(), restore_up_s=500, verify_s=200)


def test_gpu_gate_shares_up_budget_not_additive(tmp_path, rp):
    # GPU 前置门与等起服**共用** 500s 上界（非并列相加）⇒门耗时吃掉等起服预算
    sh = FakeShell(mem_max=15102, replicas="0/0")
    ticks = iter([1000, 1010, 1020, 1030, 1040, 1050, 1060])
    r = rs.Restorer(rp=rp, shell=sh, verify_path=VERIFY_V3,
                    workdir=tmp_path / "out", sleeper=lambda s: None,
                    clock=lambda: next(ticks, 1060), lock_timeout_s=0.3,
                    gpu_retries=3)
    r.run()
    assert r.restore_up_s == 500
    assert r.up_budget_remaining <= 500


# ── 硬常量禁面（AST/grep 双证・两仪器独立实现・附门有效性负控） ──
# 大值与长串：全文任何出现都属硬编码（含注释/docstring/字符串）。
FORBIDDEN_ANYWHERE = [
    15102, 40001, 339110, 68719476736, 244, 1.29,
    "7267ff1c3db0c66c9f13daa330a79e142b81418948d25c39e31c6ccf64a07dfb",
    "e9622b01071c38e4fe1ca9822a3841feab630ae13ff5ad7f540f73771e56ae86",
    "8915c75c811060064ecd2a6e476fcaddcf7e97e91e5a5a5f9f21fb0335a3711b",
    "0.1.7-sm75.1-final-v1-custom",
    "EXP-swift15-qwen3.8-flash-next-w4a16-autoround-jdchq-run-0",
    "ukisai/Swift-1.5-Qwen3.8-Flash-Next-W4A16-AutoRound",
]
# 小计数（参数项数/env 项数/容器 Env 键数）：只查**代码数值字面量**。
# 理由（具名・不掩盖）：裸全文子串会把引证行号「采集脚本:25」与先例 API 端口
# 「http://127.0.0.1:80」误判为硬常量＝恒假红；此三值作为期望值时必以代码字面量出现，
# 故 AST 臂（Constant 精确等值）＋去注释去字符串文本臂双重覆盖，判别力由下方负控实证。
FORBIDDEN_CODE_LITERAL = [25, 46, 80]


def _strip_comments_and_strings(src):
    """用 tokenize 把 COMMENT/STRING 覆盖区等长置空格（保行号列号・独立于 AST）。"""
    import tokenize
    offs = [0]
    for ln in src.splitlines(keepends=True):
        offs.append(offs[-1] + len(ln))
    buf = list(src)
    for tok in tokenize.generate_tokens(io.StringIO(src).readline):
        if tok.type in (tokenize.COMMENT, tokenize.STRING):
            a = offs[tok.start[0] - 1] + tok.start[1]
            b = offs[tok.end[0] - 1] + tok.end[1]
            for i in range(a, b):
                if buf[i] != "\n":
                    buf[i] = " "
    return "".join(buf)


def scan_hardcoded(src):
    """返回 [(行号, 命中值, 臂名)]。两臂独立：AST 精确等值／文本边界匹配。"""
    import re
    hits = []
    tree = ast.parse(src)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Constant):
            continue
        for bad in FORBIDDEN_ANYWHERE + FORBIDDEN_CODE_LITERAL:
            if isinstance(bad, str):
                if isinstance(node.value, str) and bad in node.value:
                    hits.append((node.lineno, bad, "ast"))
            elif type(node.value) is type(bad) and node.value == bad:
                hits.append((node.lineno, bad, "ast"))
    stripped = _strip_comments_and_strings(src)
    for i, ln in enumerate(stripped.splitlines()):
        for bad in FORBIDDEN_CODE_LITERAL:
            if re.search(r"(?<![\d.])%s(?![\d.])" % re.escape(str(bad)), ln):
                hits.append((i + 1, bad, "text"))
    for i, ln in enumerate(src.splitlines()):
        for bad in FORBIDDEN_ANYWHERE:
            if isinstance(bad, str):
                if bad in ln:
                    hits.append((i + 1, bad, "text-full"))
            elif re.search(r"(?<![\d.])%s(?![\d.])" % re.escape(str(bad)), ln):
                hits.append((i + 1, bad, "text-full"))
    return hits


def test_no_hardcoded_expected_constants_in_tool_ast():
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8")
    hits = [h for h in scan_hardcoded(src) if h[2] == "ast"]
    assert hits == [], "AST 臂期望值硬常量命中：%r" % hits


def test_no_hardcoded_expected_constants_in_tool_grep():
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8")
    hits = [h for h in scan_hardcoded(src) if h[2] != "ast"]
    assert hits == [], "文本臂（grep 族）双证命中：%r" % hits


@pytest.mark.parametrize("inject,bad", [
    ("WANT_PORT = 40001\n", 40001),
    ("WANT_KV = 339110\n", 339110),
    ("WANT_MEM = 15102\n", 15102),
    ("WANT_N_PARAM = 25\n", 25),
    ("WANT_N_ENV = 46\n", 46),
    ("WANT_N_ENVKEY = 80\n", 80),
    ('WANT_PORT_STR = "40001"\n', 40001),
    ('WANT_DIGEST = "sha256:7267ff1c3db0c66c9f13daa330a79e142b81418948d25c39e31c'
     '6ccf64a07dfb"\n', "7267ff1c"),
])
def test_hardcode_instrument_catches_injected_constants(inject, bad):
    # 门有效性负控：把硬常量注入源码副本⇒仪器须抓到（证非恒真放行）
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8") + "\n" + inject
    hits = scan_hardcoded(src)
    assert any(str(bad) in str(h[1]) for h in hits), "注入 %r 未被抓 ⇒ 仪器失效" % inject


def test_hardcode_instrument_positive_control_is_clean():
    # 正控：真源码须 0 命中（证仪器非「凡输入皆红」）
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8")
    assert scan_hardcoded(src) == []


def test_hardcode_instrument_ignores_citation_and_api_port():
    # 辨因负控：引证行号与先例 API 端口不得被误判（否则恒假红・修仪器不修被测件）
    src = 'SRV = "x"   # 采集脚本:25 现读\nBASE = "http://127.0.0.1:80"\n'
    assert scan_hardcoded(src) == []


# ── B-new1 修批（裁51§二 修法甲）：兜底恢复链须跑 verify v3／全档 24 项 ──
# 推导链：watchdog 是已接线 CLI（__main__）但原无 --verify 口；restore 原 DEFAULT_VERIFY
#   指 v2（23 项）且全件不 import os ⇒ 无 env 覆盖口 ⇒ watchdog 触发的兜底恢复结构性漏
#   第24项「DB 源口径四列 == 封存原值」（v3:582）。修法＝默认改指 v3＋项数下限守卫＋透传口。
# ★下限守卫是**版本下限**不是期望值：期望项数仍由 AST 从仪器件现读派生（不写死数字）。

VERIFY_V3 = pathlib.Path(
    f"{_ARCHIVE_ROOT}/20261118-仪器轨/"
    "verify-restore-行48-20261117-v3.py")


def _default_verify_path():
    from tools import hc_tp_watchdog_row48 as wd
    return pathlib.Path(wd.REPO_ROOT).parent / rs.DEFAULT_VERIFY


def test_default_verify_resolves_to_v3_not_v2():
    p = _default_verify_path()
    assert p.exists(), "默认仪器件不在盘：%s" % p
    assert p.resolve() == VERIFY_V3.resolve()
    # 等长对照：默认臂与弱仪器臂只差**路径这一处**
    assert p.resolve() != VERIFY_V2.resolve()


def test_default_verify_instrument_has_24_items():
    assert rs.expected_verify_items(_default_verify_path()) == 24


def test_expected_verify_items_floor_rejects_v2_23_items():
    # 负控①：弱仪器（v2・23 项）不得被接受为项数派生源（换弱仪器即静默跟随＝原病灶）
    with pytest.raises(rs.RestorePointError):
        rs.expected_verify_items(VERIFY_V2)


def test_expected_verify_items_floor_boundary_is_exactly_24(tmp_path):
    # 负控②（等长）：两臂只差**一个 item() 调用**（23 vs 24），其余逐字未动并断言
    body = "def item(n, name, ok, detail=''):\n    pass\n"
    lines = ["item(%d, 'i%d', True)\n" % (i, i) for i in range(1, 25)]
    p24 = tmp_path / "instrument24.py"
    p23 = tmp_path / "instrument23.py"
    p24.write_text(body + "".join(lines), encoding="utf-8")
    p23.write_text(body + "".join(lines[:-1]), encoding="utf-8")
    t24 = p24.read_text(encoding="utf-8")
    t23 = p23.read_text(encoding="utf-8")
    assert t23 == t24.replace(lines[-1], "", 1), "两臂非等长（不止差一处）"
    assert rs.expected_verify_items(p24) == 24
    with pytest.raises(rs.RestorePointError):
        rs.expected_verify_items(p23)


def test_expected_verify_items_floor_still_rejects_zero_items(tmp_path):
    # 既有 fail-closed 不弱化：数不到 item() 仍 raise（不得当 0 项相等）
    p = tmp_path / "no_items.py"
    p.write_text("x = 1\n", encoding="utf-8")
    with pytest.raises(rs.RestorePointError):
        rs.expected_verify_items(p)


def _restorer_at(tmp_path, rp, shell, verify_path, name):
    return rs.Restorer(rp=rp, shell=shell, verify_path=verify_path,
                       workdir=tmp_path / name, sleeper=lambda s: None,
                       clock=lambda: 1000, lock_timeout_s=0.3)


def test_restorer_default_arm_red_on_23_item_reading(tmp_path, rp):
    # ★B-new1 决定性对照（默认臂）：同一恢复点、同一假 shell 读数，只换 verify 路径
    sh = FakeShell(verify_items=23)
    r = _restorer_at(tmp_path, rp, sh, _default_verify_path(), "out23")
    assert r.run() == 5
    assert (tmp_path / "out23" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_RED"


def test_restorer_default_arm_green_on_24_item_reading(tmp_path, rp):
    # 正控（默认臂）：24 项全绿 rc=0 ⇒ RESTORE_GREEN（证门非「凡输入皆红」）
    sh = FakeShell(verify_items=24)
    r = _restorer_at(tmp_path, rp, sh, _default_verify_path(), "out24")
    assert r.run() == 0
    assert (tmp_path / "out24" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_GREEN"


def test_restorer_explicit_weak_instrument_is_red_not_silent_green(tmp_path, rp):
    # 负控：显式传弱仪器（v2）＋23 项读数 ⇒ 须红（不得因「项数自洽」而放行）
    sh = FakeShell(verify_items=23)
    r = _restorer_at(tmp_path, rp, sh, VERIFY_V2, "outweak")
    assert r.run() == 5
    assert (tmp_path / "outweak" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_RED"
    assert (tmp_path / "outweak" / "ALERT-恢复验收红.txt").exists()


def test_restorer_missing_verify_path_is_red_fail_closed(tmp_path, rp):
    # 负控（watchdog --verify 传坏路径的落点）：缺件 ⇒ 红＋落告警，不得抛异常逃掉
    sh = FakeShell()
    r = _restorer_at(tmp_path, rp, sh, tmp_path / "无此仪器.py", "outmiss")
    assert r.run() == 5
    assert (tmp_path / "outmiss" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_RED"
    assert (tmp_path / "outmiss" / "ALERT-恢复验收红.txt").exists()


def test_restorer_zero_item_instrument_is_red_fail_closed(tmp_path, rp):
    # 负控：仪器件在盘但数不到 item() ⇒ 红（缺读数不得当相等）
    p = tmp_path / "空仪器.py"
    p.write_text("x = 1\n", encoding="utf-8")
    sh = FakeShell()
    r = _restorer_at(tmp_path, rp, sh, p, "outzero")
    assert r.run() == 5
    assert (tmp_path / "outzero" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_RED"


# ── 适用面闭合门：verify_all_green 的 expected_n 在生产侧唯一来源须是已加下限的派生函数 ──
# 理由：verify_all_green 本身是纯比较器（不设下限・免造恒假红），故须证**没有旁路**
#   把硬编码项数喂给它；否则下限守卫可被绕＝门形同虚设。

def _expected_n_sites(sources):
    """sources＝[(件名, 源码)]；返回 [(件名, 函数名, 行号, 是否由派生函数取数, 是否硬编码)]。"""
    sites = []
    for name, src in sources:
        tree = ast.parse(src)
        for fn in [n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)]:
            derives = any(
                isinstance(x, ast.Call)
                and ((isinstance(x.func, ast.Name)
                      and x.func.id == "expected_verify_items")
                     or (isinstance(x.func, ast.Attribute)
                         and x.func.attr == "expected_verify_items"))
                for x in ast.walk(fn))
            for c in ast.walk(fn):
                if not isinstance(c, ast.Call):
                    continue
                hit = (isinstance(c.func, ast.Name)
                       and c.func.id == "verify_all_green") or \
                      (isinstance(c.func, ast.Attribute)
                       and c.func.attr == "verify_all_green")
                if hit:
                    hardcoded = len(c.args) >= 3 and isinstance(c.args[2], ast.Constant)
                    sites.append((name, fn.name, c.lineno, derives, hardcoded))
    return sites


def test_verify_all_green_expected_n_has_no_bypass_in_production():
    tools_dir = pathlib.Path(rs.__file__).parent
    files = sorted(tools_dir.glob("*.py"))
    assert len(files) >= 5, "普查面缺件（非真实空）：%s" % files
    sources = [(f.name, f.read_text(encoding="utf-8")) for f in files]
    sites = _expected_n_sites(sources)
    assert sites, "生产侧找不到 verify_all_green 调用点 ⇒ 普查面空（缺件空非真实空）"
    for name, fn, ln, derives, hardcoded in sites:
        assert derives, "%s:%s:%d 的 expected_n 非由 expected_verify_items 派生" % (
            name, fn, ln)
        assert not hardcoded, "%s:%s:%d 的 expected_n 是硬编码字面量（绕过下限）" % (
            name, fn, ln)


def test_expected_n_gate_catches_hardcoded_bypass():
    # 负控①：注入硬编码项数旁路 ⇒ 门须抓到（证非恒真放行）
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8")
    inject = ("\n\ndef bypass(rc, txt):\n"
              "    return verify_all_green(rc, txt, 23)\n")
    sites = _expected_n_sites([("injected.py", src + inject)])
    bad = [s for s in sites if s[0] == "injected.py" and s[1] == "bypass"]
    assert bad, "注入的旁路未被枚举 ⇒ 仪器失效"
    assert all(s[4] for s in bad), "硬编码臂未被判硬编码"
    assert all(not s[3] for s in bad), "旁路竟被判为已派生"


def test_expected_n_gate_catches_undrived_variable_bypass():
    # 负控②：项数取自变量但该函数不调派生函数 ⇒ 门须抓到（非硬编码亦不得放行）
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8")
    inject = ("\n\ndef bypass2(rc, txt, n):\n"
              "    return verify_all_green(rc, txt, n)\n")
    sites = _expected_n_sites([("injected2.py", src + inject)])
    bad = [s for s in sites if s[0] == "injected2.py" and s[1] == "bypass2"]
    assert bad, "注入的变量旁路未被枚举 ⇒ 仪器失效"
    assert all(not s[3] for s in bad), "未派生臂竟被判为已派生"


def test_expected_n_gate_positive_control_real_source_is_clean():
    # 正控：真源码须全绿（证仪器非「凡输入皆红」）
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8")
    sites = _expected_n_sites([("real.py", src)])
    assert sites
    assert all(s[3] and not s[4] for s in sites), sites


# ── B-new7 修批（裁69§二 修法甲）：显存列剥单位＋非法形制 fail-closed ──
# 推导链：capture v2:182-183 `--format=csv,noheader`（无 nounits）⇒ 22-八卡连续极值.csv
#   第三列带 `MiB` 后缀；verify v3:205 `int(row[2].strip().split()[0])` 剥单位正确，
#   而 restore:227 `int(row[2])` 未剥⇒ValueError⇒restore 与 closeout:215 final_state_13
#   同阻断（同一封存件：权威验收仪器能读、恢复 routine 不能读＝口径不对称）。
# ★restore 是**恢复派生源**：非法形制须红，不得学 verify 的 `continue` 静默跳过
#   （跳过＝缺卡基线静默放行）。
# ★判别力关键＝**混合臂**：四臂全非法时会撞既有「无有效样本」raise，单靠它无法区分
#   「形制门」与「空集门」⇒静默跳过实现也能假绿。故必须有「1 非法行＋239 合法行」臂，
#   并断言红出自形制门（match）而非空集门。

MEM_CELL_WITH_UNIT = "15102 MiB"   # 真封存件形制（部署窗 w0 本地副本 240/240 行逐字）
MEM_CELL_BARE = "15102"            # 夹具原态形制（修后不得回退）
THROTTLE_SEALED = "0x0000000000000000"


def _rp_with_mem_cells(dirpath, first, rest):
    """只改显存列单元格文本（首行 first・其余 rest）；其余列/行数/顺序逐字未动。"""
    d = build_restore_point(dirpath)
    p = d / "22-八卡连续极值.csv"
    rows = list(csv.reader(io.StringIO(p.read_text(encoding="utf-8"))))
    buf = io.StringIO()
    w = csv.writer(buf)
    for i, r in enumerate(rows):
        r = list(r)
        r[2] = first if i == 0 else rest
        w.writerow(r)
    p.write_text(buf.getvalue(), encoding="utf-8", newline="\n")
    return rs.RestorePoint(d), buf.getvalue()


@pytest.mark.parametrize("cell,green", [
    (MEM_CELL_WITH_UNIT, True),   # 带单位（真封存件形制）⇒ 须绿
    (MEM_CELL_BARE, True),        # 无单位（夹具原态）⇒ 须绿・不回退
    ("abc", False),               # 非数字首 token ⇒ 须红
    ("", False),                  # 空串 ⇒ 须红
])
def test_mem_cell_unit_stripped_and_illegal_form_is_red(tmp_path, cell, green):
    rp_obj, _ = _rp_with_mem_cells(tmp_path / ("arm-%s" % (cell or "empty")),
                                   cell, cell)
    if green:
        assert rp_obj.mem_baseline_mib() == [15102] * 8
        assert rp_obj.throttle_baseline() == [THROTTLE_SEALED]
    else:
        with pytest.raises(rs.RestorePointError, match="形制非法"):
            rp_obj.mem_baseline_mib()


def test_mem_cell_four_arms_are_equal_length(tmp_path):
    # 等长核：四臂只差显存列这一处，其余每行每列逐字相等（否则负控不成立）
    arms = [MEM_CELL_WITH_UNIT, MEM_CELL_BARE, "abc", ""]
    parsed = {}
    for cell in arms:
        _, txt = _rp_with_mem_cells(tmp_path / ("eq-%s" % (cell or "empty")),
                                    cell, cell)
        parsed[cell] = list(csv.reader(io.StringIO(txt)))
    counts = {len(v) for v in parsed.values()}
    assert len(counts) == 1, "四臂行数不等 ⇒ 非等长：%r" % counts
    base = parsed[MEM_CELL_WITH_UNIT]
    for cell, rows in parsed.items():
        for i, (a, b) in enumerate(zip(base, rows)):
            assert len(a) == len(b), "第%d行列数不等" % i
            for j in range(len(a)):
                if j == 2:
                    assert b[j] == cell, "第%d行显存列非本臂值" % i
                else:
                    assert a[j] == b[j], "第%d行第%d列被改动 ⇒ 非等长" % (i, j)


@pytest.mark.parametrize("first,green", [
    (MEM_CELL_WITH_UNIT, True),   # 正控：首行合法 ⇒ 全 240 行出基线
    ("abc", False),               # 负控：1 非法行＋239 合法行 ⇒ 须红（静默跳过会假绿）
])
def test_mixed_arm_discriminates_fail_closed_vs_silent_skip(tmp_path, first, green):
    rp_obj, _ = _rp_with_mem_cells(tmp_path / ("mix-%s" % first),
                                   first, MEM_CELL_WITH_UNIT)
    if green:
        assert rp_obj.mem_baseline_mib() == [15102] * 8
    else:
        # match 钉死红出自形制门：若实现静默跳过，其余 239 行仍出基线⇒本臂绿＝假绿
        with pytest.raises(rs.RestorePointError, match="形制非法"):
            rp_obj.mem_baseline_mib()


@pytest.mark.parametrize("cell", ["MiB", "15102MiB", "   "])
def test_pure_unit_glued_and_blank_cells_are_red(tmp_path, cell):
    # 纯单位／无空格粘连／纯空白：均属非法形制，不得静默容忍（容忍＝口径漂移）
    rp_obj, _ = _rp_with_mem_cells(tmp_path / ("bad-%d" % len(cell)), cell, cell)
    with pytest.raises(rs.RestorePointError, match="形制非法"):
        rp_obj.mem_baseline_mib()


def test_unit_and_bare_forms_yield_identical_expectations(tmp_path):
    # 同口径对拍：带单位与无单位两臂的全部 20 个派生源须逐值相等
    a, _ = _rp_with_mem_cells(tmp_path / "u", MEM_CELL_WITH_UNIT, MEM_CELL_WITH_UNIT)
    b, _ = _rp_with_mem_cells(tmp_path / "b", MEM_CELL_BARE, MEM_CELL_BARE)
    ea, eb = a.expectations(), b.expectations()
    assert len(ea) == 20, "派生源数须 20（穷尽面）：%r" % sorted(ea)
    assert ea == eb


# ══ B-new89 修批（裁73§二/§三 修法甲）：mid 独立入参＋DB→API 枚举归一＋错误体全文
#    ＋跨载体同口径＋复现载体门控默认关。判据源＝任务书-B-new89修批-20261118-v1.md §二。
#    ★负控不测副本：INNER_PUT 与 set_row_env 内嵌核均提取**产品真串** exec（沿
#      tests/test_hc_tp_set_row_env.py:26-33 PYCORE 先例）；假引擎/假 docker/假 psql，
#      零真网络・零真 docker・零 PUT 到服务器。
# ══

ENUM_UPPER = {"access_policy": "AUTHED", "placement_strategy": "SPREAD",
              "source": "MODEL_SCOPE"}
# 证据件（只读）：重跑窗以 API GET 为 schema 权威参照的逐键值对拍读数
EVID_PROOF = pathlib.Path(
    f"{_ARCHIVE_ROOT}/20261118-部署窗重跑/"
    "B-new8穷尽下游证明-v1.json")
SET_ENV_SH = pathlib.Path(rs.__file__).resolve().parent / "hc_tp_set_row_env.sh"
REPLICA_NAME = "26-性能复现-恢复后.json"      # perf_ruler:63 FILE_NAMES["replica"]


def _carrier():
    from tools import hc_tp_restore_with_perf_v1 as cp
    return cp


def _rp_with_enums(dirpath, overrides=None, drop=()):
    """真夹具＋三枚举大写（夹具原本只有 source）；overrides/drop 供负控臂。"""
    d = build_restore_point(dirpath)
    base = json.loads((d / "row48-整档.json").read_text(encoding="utf-8"))
    base.update(ENUM_UPPER)
    if overrides:
        base.update(overrides)
    for k in drop:
        base.pop(k, None)
    (d / "row48-整档.json").write_text(json.dumps(base, ensure_ascii=False),
                                      encoding="utf-8")
    return rs.RestorePoint(d), base


class _FakeResp:
    def __init__(self, status, obj):
        self.status = status
        self._b = json.dumps(obj, ensure_ascii=False).encode("utf-8")

    def read(self):
        return self._b

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _run_inner_put(monkeypatch, payload, mid_args, rows=None, put_error=None):
    """exec 产品 INNER_PUT 真串：假 gpustack.security／假 urlopen／假 psql。

    返回 (rc, stdout, calls, psql_calls)；calls=[(method, path, body)]⇒可断言 URL 与零 PUT。
    """
    import contextlib
    import types
    import urllib.error
    import urllib.request

    calls, psql_calls = [], []
    rows = rows or {}
    sealed_name = payload.get("name")

    def fake_urlopen(req, timeout=None):
        path = req.full_url.split("127.0.0.1:80")[-1]
        method = req.get_method()
        body = json.loads(req.data.decode("utf-8")) if req.data else None
        calls.append((method, path, body))
        key = (method, path)
        if key in rows:
            v = rows[key]
            if isinstance(v, urllib.error.HTTPError):
                raise v
            return _FakeResp(200, v)
        if method == "GET":
            return _FakeResp(200, {"id": path.rsplit("/", 1)[-1], "name": sealed_name})
        if put_error is not None:
            raise put_error
        return _FakeResp(200, {"state": "running", "replicas": 1})

    sec = types.ModuleType("gpustack.security")
    sec.generate_access_key = lambda: "AKfake0001"
    sec.generate_secret_key = lambda: "SKfake0001"
    sec.get_secret_hash = lambda s: "hashfake"
    pkg = types.ModuleType("gpustack")
    pkg.security = sec
    monkeypatch.setitem(sys.modules, "gpustack", pkg)
    monkeypatch.setitem(sys.modules, "gpustack.security", sec)
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    class _CP:
        returncode = 0

    def fake_run(argv, **kw):
        psql_calls.append(list(argv))
        return _CP()

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr(sys, "stdin",
                        io.StringIO(json.dumps(payload, ensure_ascii=False)))
    # ★须注入 argv：容器内形制＝python3 -c <脚本> <mid>⇒argv[0]='-c'、argv[1]=mid。
    #   不注入则脚本读到 pytest 自身 argv⇒mid 门以错误理由红＝负控恒不命中（假装有控）。
    monkeypatch.setattr(sys, "argv", ["-c"] + list(mid_args))
    buf = io.StringIO()
    rc = 0
    with contextlib.redirect_stdout(buf):
        try:
            exec(compile(rs.INNER_PUT, "INNER_PUT_under_test", "exec"),
                 {"__name__": "inner_put_under_test"})
        except SystemExit as ex:
            rc = ex.code
    return rc, buf.getvalue(), calls, psql_calls


# ── ① mid 独立入参（B-new8・先例 row26-start.py:8 MID 常量同构） ──

def test_inner_put_mid_from_argv_when_payload_has_no_id(monkeypatch, rp):
    payload = rs.derive_api_payload(rp)
    assert "id" not in payload, "前提：derive 已按 NOT_SETTABLE 剔 id（B-new8 真因）"
    rc, out, calls, _ = _run_inner_put(monkeypatch, payload, [str(rp.model_id())])
    assert rc == 0, out
    puts = [c for c in calls if c[0] == "PUT"]
    assert len(puts) == 1
    assert puts[0][1] == "/v2/models/%d" % rp.model_id()
    assert "None" not in puts[0][1]
    assert "PUT 200" in out


def test_inner_put_mid_follows_perturbed_restore_point(monkeypatch, tmp_path):
    # 负控：改封存 id ⇒ URL 须跟随（证 mid 非硬编码 48）
    rp_obj, base = _rp_with_enums(tmp_path / "rp-id", overrides={"id": 51})
    payload = rs.derive_api_payload(rp_obj)
    rc, out, calls, _ = _run_inner_put(monkeypatch, payload, [str(rp_obj.model_id())])
    assert rc == 0, out
    assert [c[1] for c in calls if c[0] == "PUT"] == ["/v2/models/51"]
    assert base["id"] == 51


@pytest.mark.parametrize("mid_args,marker", [
    ([], "MID_ARG_MISSING"),
    (["abc"], "MID_ARG_NOT_INT"),
    (["0"], "MID_ARG_NOT_POSITIVE"),
    (["-1"], "MID_ARG_NOT_POSITIVE"),
])
def test_inner_put_bad_mid_is_red_with_zero_put(monkeypatch, rp, mid_args, marker):
    payload = rs.derive_api_payload(rp)
    rc, out, calls, _ = _run_inner_put(monkeypatch, payload, mid_args)
    assert rc == 2, out
    assert marker in out
    assert [c for c in calls if c[0] == "PUT"] == [], "坏 mid 不得发出任何 PUT"


def test_inner_put_wrong_mid_identity_mismatch_red_before_put(monkeypatch, rp):
    # 负控：mid 指向**存在的别行**（name 不符封存）⇒写前身份门红且零 PUT（不写坏别行）
    payload = rs.derive_api_payload(rp)
    rows = {("GET", "/v2/models/26"): {"id": 26, "name": "another-row"}}
    rc, out, calls, _ = _run_inner_put(monkeypatch, payload, ["26"], rows=rows)
    assert rc == 5, out
    assert "IDENTITY_MISMATCH" in out
    assert [c for c in calls if c[0] == "PUT"] == []
    assert [c[0] for c in calls] == ["GET"], "只许只读 GET"


def test_inner_put_identity_get_fail_is_red_with_zero_put(monkeypatch, rp):
    import urllib.error
    payload = rs.derive_api_payload(rp)
    err = urllib.error.HTTPError("u", 404, "Not Found", {},
                                 io.BytesIO(b'{"code":404}'))
    rc, out, calls, _ = _run_inner_put(
        monkeypatch, payload, [str(rp.model_id())],
        rows={("GET", "/v2/models/%d" % rp.model_id()): err})
    assert rc == 5, out
    assert "IDENTITY_GET_FAIL" in out
    assert [c for c in calls if c[0] == "PUT"] == []


def test_restorer_wires_model_id_into_inner_put_argv(tmp_path, rp):
    # ★门接线硬证（门3a）：函数存在≠被调用⇒核产品写行段真把 mid 放进 argv
    class DownShell(FakeShell):
        put_input = None

        def run(self, argv, timeout=120, input=None):
            joined = " ".join(argv)
            if "replicas||'/'||ready_replicas" in joined:
                self.calls.append(list(argv))
                return "0/0", "", 0
            if "put_model" in joined:
                self.put_input = input      # 后续 psql/verify 会覆写 stdin_seen⇒此处专捕
            return super().run(argv, timeout, input)

    sh = DownShell()
    r = make_restorer(tmp_path, rp, sh)
    r.run()
    puts = [c for c in sh.calls if "put_model" in " ".join(c)]
    assert len(puts) == 1, "写行段须真调 INNER_PUT"
    assert puts[0][-1] == str(rp.model_id()), "mid 须作独立末位入参"
    assert puts[0][-2] == rs.INNER_PUT
    body = json.loads(sh.put_input)
    assert "id" not in body


def test_restorer_mid_argv_follows_perturbed_id(tmp_path, tmp_path_factory):
    rp_obj, _ = _rp_with_enums(tmp_path_factory.mktemp("rp2") / "rp",
                               overrides={"id": 51})

    class DownShell(FakeShell):
        def run(self, argv, timeout=120, input=None):
            if "replicas||'/'||ready_replicas" in " ".join(argv):
                self.calls.append(list(argv))
                return "0/0", "", 0
            return super().run(argv, timeout, input)

    sh = DownShell()
    r = rs.Restorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                    workdir=tmp_path / "out", sleeper=lambda s: None,
                    clock=lambda: 1000, lock_timeout_s=0.3)
    r.run()
    puts = [c for c in sh.calls if "put_model" in " ".join(c)]
    assert puts and puts[0][-1] == "51"


# ── ② DB→API 枚举归一（B-new9・映射恰 3・现读派生・未知枚举红） ──

def test_enum_map_exactly_three_keys_str_to_str_lower():
    m = rs.DB_TO_API_ENUM
    assert len(m) == 3, "映射恰 3 键（穷尽下游证明：4=1(path)+3(enum)）"
    assert set(m) == {"access_policy", "placement_strategy", "source"}
    for field, sub in m.items():
        assert len(sub) == 1, field
        for db, api in sub.items():
            assert isinstance(db, str) and isinstance(api, str)
            assert db.lower() == api and db != api, "须大写 DB→小写 API"


def test_enum_map_equals_evidence_reading_not_guess():
    # ★映射现读派生核：产品声明须与只读对拍证据件逐键全等（防硬编码猜/防漂移）
    proof = json.loads(EVID_PROOF.read_text(encoding="utf-8"))
    evid = {k: {v["db"]: v["api"]} for k, v in proof["B_new9_枚举映射"].items()}
    assert rs.DB_TO_API_ENUM == evid
    assert proof["映射件数"] == 3 and proof["修后残余差集"] == []


def test_derive_normalizes_three_enums_upper_to_lower(tmp_path):
    rp_obj, base = _rp_with_enums(tmp_path / "rp-e")
    p = rs.derive_api_payload(rp_obj)
    for k, api in (("access_policy", "authed"), ("placement_strategy", "spread"),
                   ("source", "model_scope")):
        assert base[k] == ENUM_UPPER[k]
        assert p[k] == api, k


def test_derive_changes_only_replicas_and_three_enums(tmp_path):
    # 其余整档逐字不动（差异键集恰 4＝1＋3・与穷尽下游证明同口径）
    # ★本臂须把封存 replicas 置 0：夹具原态 replicas=1 时 derive 的 replicas=1 属无操作
    #   ⇒差异集只剩 3 枚举，本臂就失去「1＋3＝4」的判别力（正控断言对象错位教训）
    rp_obj, base = _rp_with_enums(tmp_path / "rp-d", overrides={"replicas": 0})
    p = rs.derive_api_payload(rp_obj)
    diff = sorted(k for k in p if k not in rs.NOT_SETTABLE and p[k] != base.get(k))
    assert diff == ["access_policy", "placement_strategy", "replicas", "source"]
    assert base["replicas"] == 0 and p["replicas"] == 1
    assert set(p) == {k for k in base if k not in rs.NOT_SETTABLE}


@pytest.mark.parametrize("field,bad", [
    ("access_policy", "PUBLIC"), ("placement_strategy", "BINPACK"),
    ("source", "HUGGINGFACE"), ("source", "model_scope_typo"),
])
def test_derive_unknown_enum_is_red(tmp_path, field, bad):
    rp_obj, _ = _rp_with_enums(tmp_path / ("rp-u-%s" % bad), overrides={field: bad})
    with pytest.raises(rs.RestorePointError, match="未知枚举"):
        rs.derive_api_payload(rp_obj)


def test_derive_non_string_enum_is_red(tmp_path):
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-t", overrides={"source": 123})
    with pytest.raises(rs.RestorePointError, match="非字符串"):
        rs.derive_api_payload(rp_obj)


def test_derive_is_idempotent_on_api_form(tmp_path):
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-i", overrides={
        "access_policy": "authed", "placement_strategy": "spread",
        "source": "model_scope"})
    p = rs.derive_api_payload(rp_obj)
    assert p["source"] == "model_scope" and p["access_policy"] == "authed"
    assert rs.derive_api_payload(rp_obj) == p


def test_derive_absent_enum_keys_not_invented(tmp_path):
    rp_obj, base = _rp_with_enums(tmp_path / "rp-a",
                                  drop=("access_policy", "placement_strategy"))
    p = rs.derive_api_payload(rp_obj)
    assert "access_policy" not in base and "access_policy" not in p
    assert "placement_strategy" not in p
    assert p["source"] == "model_scope"


def test_derive_null_enum_passes_through(tmp_path):
    # 合法 NULL 非枚举值⇒原样透传（必填与否由 API 校验层判・不在此放宽也不在此误红）
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-n", overrides={"placement_strategy": None})
    assert rs.derive_api_payload(rp_obj)["placement_strategy"] is None


# ── ③ 口径分层：报告层 DB 大写 vs 写行层 API 小写（负控证两口径不混） ──

def test_report_layer_keeps_db_upper_while_write_layer_lower(tmp_path):
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-layer")
    assert rp_obj.source_columns()["source"] == "MODEL_SCOPE"
    assert rs.rollback_expected_lines(rp_obj)[0] == "source=MODEL_SCOPE"
    assert rs.derive_api_payload(rp_obj)["source"] == "model_scope"
    # 报告层不经归一⇒改映射不得污染报告层（两口径分列）
    assert rp_obj.expectations()["source_columns"]["source"] == "MODEL_SCOPE"


def test_normalize_does_not_touch_report_layer_functions(tmp_path):
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-layer2")
    before = rs.rollback_expected_lines(rp_obj)
    rs.derive_api_payload(rp_obj)
    assert rs.rollback_expected_lines(rp_obj) == before
    cmds = rs.rollback_source_commands(rp_obj)
    assert all("select" in " ".join(c).lower() for c in cmds)
    joined = " ".join(" ".join(c) for c in cmds).lower()
    assert not any(w in joined for w in ("update ", "delete ", "insert ", "drop "))


# ── ⑥ 错误体全文打印（原 [:400] 截断令 4 条校验错只见前 2 条） ──

def test_inner_put_prints_full_error_body_not_truncated(monkeypatch, rp):
    import urllib.error
    one = ("  {'type': 'enum', 'loc': ('body', 'source'), 'msg': \"Input should be "
           "'huggingface', 'model_scope' or 'local_path'\", 'input': 'MODEL_SCOPE'}\n")
    body = json.dumps({"code": 422, "reason": "Invalid",
                       "message": "4 validation errors:\n" + one * 4}, ensure_ascii=False)
    assert len(body) > 400, "前提：错误体须长于原截断阈值否则本臂无判别力"
    err = urllib.error.HTTPError("u", 422, "Invalid", {},
                                 io.BytesIO(body.encode("utf-8")))
    payload = rs.derive_api_payload(rp)
    rc, out, calls, _ = _run_inner_put(
        monkeypatch, payload, [str(rp.model_id())], put_error=err)
    assert rc == 5
    assert "HTTP_ERROR_BODY 422" in out
    assert body[-120:] in out, "尾部（第4条错）须逐字可见⇒证不截断"
    assert body in out


def test_inner_put_source_has_no_400_truncation():
    src = pathlib.Path(rs.__file__).read_text(encoding="utf-8")
    code = "\n".join(ln for ln in src.splitlines()
                     if not ln.strip().startswith("#"))
    assert "e.read().decode()[:400]" not in code
    assert "HTTP_ERROR_BODY" in code


# ── 跨载体同口径（set_row_env.sh 内嵌核・两存沿 NOT_SETTABLE 先例＋对拍门防漂移） ──

def _set_env_core():
    import re
    src = SET_ENV_SH.read_text(encoding="utf-8")
    m = re.search(r"<<'PYCORE'\n(.*?)\nPYCORE\n", src, re.S)
    assert m, "找不到 PYCORE heredoc ⇒ 载体形制被改坏"
    ns = {"__name__": "pycore_under_test"}
    exec(compile(m.group(1), str(SET_ENV_SH) + ":PYCORE", "exec"), ns)
    return ns


def _run_set_env(rp_dir, out_dir, value="1", apply="0", extra_env=None):
    import os
    env = dict(os.environ)
    env.update({"HC_TP_RESTORE_POINT": str(rp_dir), "HC_TP_OUT": str(out_dir),
                "HC_TP_PYTHON": sys.executable, "HC_TP_APPLY": apply,
                "PYTHONIOENCODING": "utf-8"})
    if extra_env:
        env.update(extra_env)
    tag = (rp_dir / "06-镜像tag.txt").read_text(encoding="utf-8").strip()
    r = subprocess.run(["bash", str(SET_ENV_SH), tag, "VLLM_SM75_HC_TP", value],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", env=env, timeout=120,
                       stdin=subprocess.DEVNULL)
    return r


def test_set_env_core_maps_equal_product_maps():
    ns = _set_env_core()
    assert ns["DB_TO_API_ENUM"] == rs.DB_TO_API_ENUM, "两载体映射漂移⇒同口径门红"
    assert ns["NOT_SETTABLE"] == rs.NOT_SETTABLE


def test_set_env_core_normalize_same_behavior_as_product():
    ns = _set_env_core()
    payload = dict(ENUM_UPPER, env={"a": "1"}, replicas=1)
    got = ns["normalize_db_enums"](payload)
    assert got == rs.normalize_db_enums(payload)
    with pytest.raises(ns["SetRowEnvError"], match="未知枚举"):
        ns["normalize_db_enums"](dict(payload, source="PUBLIC"))


def test_set_env_cli_payload_enums_match_product_write_layer(tmp_path):
    rp_obj, base = _rp_with_enums(tmp_path / "rp-sh")
    r = _run_set_env(rp_obj.path, tmp_path / "out-sh")
    assert r.returncode == 0, r.stderr + r.stdout
    p = json.loads((tmp_path / "out-sh" / "set-env-payload.json").read_text(
        encoding="utf-8"))
    prod = rs.derive_api_payload(rp_obj)
    for k in ENUM_UPPER:
        assert p[k] == prod[k] == ENUM_UPPER[k].lower(), k
    assert p["replicas"] == base["replicas"], "切 env 载体不动 replicas（既有判据不弱化）"
    assert p["env"]["VLLM_SM75_HC_TP"] == "1"


def test_set_env_cli_unknown_enum_is_red(tmp_path):
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-sh-bad",
                               overrides={"access_policy": "PUBLIC"})
    r = _run_set_env(rp_obj.path, tmp_path / "out-sh-bad")
    assert r.returncode != 0
    assert "未知枚举" in (r.stderr + r.stdout)
    assert not (tmp_path / "out-sh-bad" / "set-env-payload.json").exists()


def test_set_env_inner_mid_guard_and_identity_gate_present():
    import re
    src = SET_ENV_SH.read_text(encoding="utf-8")
    inner = re.search(r"<<'PYINNER'\n(.*?)\nPYINNER\n", src, re.S).group(1)
    compile(inner, "PYINNER", "exec")
    for marker in ("MID_ARG_MISSING", "MID_ARG_NOT_INT", "MID_ARG_NOT_POSITIVE",
                   "IDENTITY_GET_FAIL", "IDENTITY_MISMATCH", "HTTP_ERROR_BODY"):
        assert marker in inner, marker
    assert "e.read().decode()[:400]" not in inner
    # 门须在解包之前（否则先 IndexError⇒具名门永不命中）
    assert inner.index("MID_ARG_MISSING") < inner.index("key = sys.argv[2]")


# ── ④ 复现载体转正：门控默认关（默认关＝与产品逐字同）＋开门只覆写 _wait_up ──

def test_carrier_overrides_only_wait_up_among_product_methods():
    cp = _carrier()
    prod = {n for n, v in vars(rs.Restorer).items() if callable(v)}
    mine = {n for n, v in vars(cp.PerfRestorer).items() if callable(v)}
    assert mine & prod == {"__init__", "_wait_up"}
    assert mine - prod == {"write_record"}, "新增方法不得覆写产品门"
    tree = ast.parse(pathlib.Path(cp.__file__).read_text(encoding="utf-8"))
    cls = [n for n in ast.walk(tree)
           if isinstance(n, ast.ClassDef) and n.name == "PerfRestorer"]
    assert len(cls) == 1
    assert [b.id for b in cls[0].bases if isinstance(b, ast.Name)] == ["Restorer"] or \
        any(isinstance(b, ast.Attribute) and b.attr == "Restorer" for b in cls[0].bases)
    wait = [n for n in cls[0].body
            if isinstance(n, ast.FunctionDef) and n.name == "_wait_up"]
    assert len(wait) == 1
    first = wait[0].body[0]
    assert isinstance(first, ast.Assign) and isinstance(first.value, ast.Call), \
        "_wait_up 首句须调 super()（产品起服判定全量承载）"
    assert isinstance(first.value.func, ast.Attribute)
    assert first.value.func.attr == "_wait_up"


def test_carrier_perf_budget_derived_from_grace_not_hardcoded(tmp_path, rp):
    cp = _carrier()
    assert cp.RESTORE_GRACE_S == 900          # 帽表v3:23（一字未动）
    assert rs.RESTORE_SEGMENT_S == 650 and rs.RESTORE_UP_S == 500
    assert rs.RESTORE_VERIFY_S == 150         # 帽表v3:28（一字未动）
    r = cp.PerfRestorer(rp=rp, shell=FakeShell(), verify_path=VERIFY_V3,
                        workdir=tmp_path / "out", sleeper=lambda s: None,
                        clock=lambda: 1000, lock_timeout_s=0.3)
    assert r.perf_timeout_s == 900 - (500 + 150) == 250
    assert r.restore_up_s + r.perf_timeout_s + r.verify_s <= cp.RESTORE_GRACE_S
    # 负控：改 up/verify 实参⇒采集预算须**跟随派生**（证非硬编码 250）
    r2 = cp.PerfRestorer(rp=rp, shell=FakeShell(), verify_path=VERIFY_V3,
                         workdir=tmp_path / "out2", sleeper=lambda s: None,
                         clock=lambda: 1000, lock_timeout_s=0.3,
                         restore_up_s=400, verify_s=100)
    assert r2.perf_timeout_s == 900 - (400 + 100) == 400 != r.perf_timeout_s
    # 产品帽门未被弱化：up＋verify 超 650 仍由产品 __init__ 拒（不是本件拒）
    with pytest.raises(ValueError, match="帽表恢复段"):
        cp.PerfRestorer(rp=rp, shell=FakeShell(), verify_path=VERIFY_V3,
                        workdir=tmp_path / "out3", sleeper=lambda s: None,
                        clock=lambda: 1000, lock_timeout_s=0.3,
                        restore_up_s=500, verify_s=200)


def test_carrier_gate_off_is_identical_to_product_cli(tmp_path, rp, monkeypatch):
    cp = _carrier()

    def run_one(main, tag):
        sh = FakeShell()
        monkeypatch.setattr(rs, "Shell", lambda: sh)
        wd = tmp_path / tag
        rc = main(["--restore-point", str(rp.path), "--workdir", str(wd),
                   "--verify", str(VERIFY_V3)])
        files = {p.name: p.read_bytes() for p in wd.rglob("*") if p.is_file()}
        # 调用序列里的 workdir 名属本次运行标识⇒归一后对拍（其余逐字比）
        calls = [[str(x).replace(str(wd), "<WD>") for x in c] for c in sh.calls]
        return rc, files, calls

    a_rc, a_files, a_calls = run_one(rs.main, "prod")
    b_rc, b_files, b_calls = run_one(cp.main, "carrier-off")
    assert a_rc == b_rc == 0
    assert set(a_files) == set(b_files), "默认关不得多写任何件（零额外写）"
    for name, blob in a_files.items():
        if name == "window-heartbeat.txt":
            # 心跳含运行时时钟（CLI 用 time.time 默认实参）⇒比形制不比字节
            assert b_files[name].strip().isdigit() and blob.strip().isdigit()
            continue
        assert b_files[name] == blob, "默认关须与产品逐字同：%s" % name
    assert a_calls == b_calls, "调用序列须逐字同（workdir 名归一后）"
    assert not any("perf_ruler" in " ".join(c) for c in b_calls)


def test_carrier_gate_off_does_not_import_perf_ruler(tmp_path, rp, monkeypatch):
    # 默认关路径不拉 perf_ruler 依赖（其导入期会拉 g0 指纹件）⇒懒导入核
    cp = _carrier()
    monkeypatch.setattr(rs, "Shell", lambda: FakeShell())
    real_import = __import__
    seen = []

    def spy(name, *a, **kw):
        seen.append(name)
        return real_import(name, *a, **kw)

    monkeypatch.setattr("builtins.__import__", spy)
    rc = cp.main(["--restore-point", str(rp.path), "--workdir", str(tmp_path / "o"),
                  "--verify", str(VERIFY_V3)])
    assert rc == 0
    assert not any("perf_ruler" in n for n in seen), seen


class PerfAwareShell(FakeShell):
    """假 verify：第20项按「恢复后复现件是否在盘」判绿红（镜像 verify v3:430-456 缺件即红）。"""

    def __init__(self, rp_dir, **kw):
        super().__init__(**kw)
        self.rp_dir = pathlib.Path(rp_dir)

    def run(self, argv, timeout=120, input=None):
        if "verify-restore" in " ".join(argv):
            self.calls.append(list(argv))
            has = (self.rp_dir / REPLICA_NAME).is_file()
            text = "".join("%2d. item%-36d %s\n"
                           % (i, i, "GREEN" if (i != 20 or has) else "RED")
                           for i in range(1, self.verify_items + 1))
            return text, "", self.verify_rc
        return super().run(argv, timeout, input)


def _fake_perf(monkeypatch, rp_dir, perf_rc=0, write=True):
    """假 perf_ruler 子进程（只替外部依赖・不改判据）；记录 argv 与调用序。"""
    import types
    real_run = subprocess.run
    seen = []

    def fake_run(argv, **kw):
        if any("hc_tp_perf_ruler.py" in str(x) for x in argv):
            seen.append(list(argv))
            if write and perf_rc == 0:
                (pathlib.Path(rp_dir) / REPLICA_NAME).write_text(
                    json.dumps({"t1_ms_median": 14.5, "ruler": "direct-out256-5run-c1-itl-sumcount"}),
                    encoding="utf-8")
            return types.SimpleNamespace(returncode=perf_rc, stdout=b"", stderr=b"")
        return real_run(argv, **kw)

    monkeypatch.setattr(subprocess, "run", fake_run)
    return seen


def test_carrier_gate_on_collects_replica_between_up_and_verify(tmp_path, monkeypatch):
    cp = _carrier()
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-on")
    sh = PerfAwareShell(rp_obj.path)
    seen = _fake_perf(monkeypatch, rp_obj.path)
    r = cp.PerfRestorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                        workdir=tmp_path / "out-on", sleeper=lambda s: None,
                        clock=lambda: 1000, lock_timeout_s=0.3, perf_tag="t1")
    rc = r.run()
    assert rc == 0, r.log
    assert len(seen) == 1
    assert "--mode" in seen[0] and seen[0][seen[0].index("--mode") + 1] == "replica"
    assert seen[0][seen[0].index("--tag") + 1] == "t1"
    assert (rp_obj.path / REPLICA_NAME).is_file()
    assert r.perf_rec["fired"] is True and r.perf_rec["perf_rc"] == 0
    # ★时序硬证：复现采集须在产品 verify **之前**⇒verify 运行时件已在盘⇒第20项绿。
    #   （PerfAwareShell 在 verify 被调那一刻读盘判第20项⇒绿即证采集先于 verify）
    #   读 verify-stdout.txt：产品把 shell stdout 落该件；verify-恢复后.out 由**真仪器**自己写，
    #   假 shell 不产该件⇒读它属读错载体（首轮 FileNotFoundError 教训）。
    vout = (tmp_path / "out-on" / "verify-stdout.txt").read_text(encoding="utf-8")
    items = dict((n, ok) for n, _, ok in rs.parse_verify_results(vout))
    assert len(items) == 24 and items[20] is True
    assert (tmp_path / "out-on" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_GREEN"


@pytest.mark.parametrize("perf_rc,write", [(1, False), (124, False), (0, False)])
def test_carrier_collection_failure_is_red_not_faked(tmp_path, monkeypatch,
                                                     perf_rc, write):
    # ★fail-closed 负控：采集失败/超时/成功但件未落 ⇒ 不吞不伪造 ⇒ 第20项自然红 ⇒ rc=5
    cp = _carrier()
    rp_obj, _ = _rp_with_enums(tmp_path / ("rp-f%d%s" % (perf_rc, write)))
    sh = PerfAwareShell(rp_obj.path)
    _fake_perf(monkeypatch, rp_obj.path, perf_rc=perf_rc, write=write)
    r = cp.PerfRestorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                        workdir=tmp_path / "out-f", sleeper=lambda s: None,
                        clock=lambda: 1000, lock_timeout_s=0.3)
    rc = r.run()
    assert rc == 5, r.log
    assert not (rp_obj.path / REPLICA_NAME).exists(), "不得伪造复现件"
    assert (tmp_path / "out-f" / "restore-结论.txt").read_text(
        encoding="utf-8").strip() == "RESTORE_RED"
    vout = (tmp_path / "out-f" / "verify-stdout.txt").read_text(encoding="utf-8")
    assert [n for n, _, ok in rs.parse_verify_results(vout) if not ok] == [20]
    assert "不伪造" in r.perf_rec["note"]


def test_carrier_never_overwrites_existing_replica(tmp_path, monkeypatch):
    cp = _carrier()
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-exist")
    sentinel = b'{"pre-existing":true}\n'
    (rp_obj.path / REPLICA_NAME).write_bytes(sentinel)
    sh = PerfAwareShell(rp_obj.path)
    seen = _fake_perf(monkeypatch, rp_obj.path)
    r = cp.PerfRestorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                        workdir=tmp_path / "out-ex", sleeper=lambda s: None,
                        clock=lambda: 1000, lock_timeout_s=0.3)
    assert r.run() == 0
    assert (rp_obj.path / REPLICA_NAME).read_bytes() == sentinel, "证据件永不改写"
    assert seen == [], "件已在盘⇒不重采"
    assert r.perf_rec["target_existed_before"] is True


def test_carrier_up_failure_does_not_collect(tmp_path, monkeypatch):
    # 产品起服判定未过⇒不采复现件（走产品恢复超时红路径 rc=4・不误报）
    cp = _carrier()
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-down")
    sh = PerfAwareShell(rp_obj.path, replicas="0/0")
    seen = _fake_perf(monkeypatch, rp_obj.path)
    ticks = iter([1000 + i * 10 for i in range(200)])
    r = cp.PerfRestorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                        workdir=tmp_path / "out-down", sleeper=lambda s: None,
                        clock=lambda: next(ticks, 9999), lock_timeout_s=0.3,
                        gpu_retries=1)
    rc = r.run()
    assert rc == 4, r.log
    assert seen == []
    assert r.perf_rec["wait_up_ok"] is False
    assert not (rp_obj.path / REPLICA_NAME).exists()


def test_carrier_gate_on_writes_record_but_gate_off_does_not(tmp_path, rp, monkeypatch):
    cp = _carrier()
    sh = FakeShell()
    monkeypatch.setattr(rs, "Shell", lambda: sh)
    _fake_perf(monkeypatch, rp.path)
    rc = cp.main(["--restore-point", str(rp.path), "--workdir", str(tmp_path / "g-on"),
                  "--verify", str(VERIFY_V3), "--with-perf-replica"])
    assert rc == 0
    assert list((tmp_path / "g-on").glob("restore-with-perf-读数-v*.json"))
    rc2 = cp.main(["--restore-point", str(rp.path), "--workdir", str(tmp_path / "g-off"),
                   "--verify", str(VERIFY_V3)])
    assert rc2 == 0
    assert not list((tmp_path / "g-off").glob("restore-with-perf-读数-v*.json"))


# ── ⑤ B-new10 修批（裁82§三 修法甲）：复现载体连接端口**现读DB**＋端口漂移臂 ──
# 根因：载体原用 rp.port()＝封存端口，而平台重建实例会重新分配端口（重跑v2 实证：实例
#   244→245・40001→40000）⇒perf_ruler 连封存端口得 ConnectionRefused⇒复现件未产⇒第20项红。
#   产品 _wait_up:727 与 verify 第7/8/9项均现读DB⇒唯独载体用封存值。
# 本组钉：①现读端口被消费（漂移臂）②**真 HTTP 连接**连得上／喂错端口拒连 ③现读不可用
#   fail-closed（不退回封存值・不伪造）④漂移披露进证据件 ⑤AST 接线门（不得复发改回封存值）。
# 安全：只连 127.0.0.1 本地假引擎（rs.HOST 在本组内被 monkeypatch 成 127.0.0.1）⇒不连服务器・
#   不占卡・零 PUT；假引擎与替身 perf 只写 pytest tmp_path・复现件自标 stand_in 非真测量。

class LivePortShell(PerfAwareShell):
    """只改「DB 现读端口」这一处（平台重分配臂）；http_ok 记录端口但不作门（沿 FakeShell）。"""

    def __init__(self, rp_dir, live_port, **kw):
        super().__init__(rp_dir, **kw)
        self.live_port = str(live_port)
        self.http_ports = []

    def run(self, argv, timeout=120, input=None):
        if "(ports->0)" in " ".join(argv):
            self.calls.append(list(argv))
            return self.live_port, "", 0
        return super().run(argv, timeout, input)

    def http_ok(self, port):
        self.http_ports.append(str(port))
        return True


def test_carrier_uses_live_db_port_not_sealed(tmp_path, monkeypatch):
    """①端口漂移臂正控：封存 40001／DB 现读 40000⇒载体与产品起服判定均消费 40000。"""
    cp = _carrier()
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-drift")
    assert rp_obj.port() == 40001, "臂前提：封存端口须为 40001"
    sh = LivePortShell(rp_obj.path, live_port=40000)
    seen = _fake_perf(monkeypatch, rp_obj.path)
    r = cp.PerfRestorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                        workdir=tmp_path / "out-drift", sleeper=lambda s: None,
                        clock=lambda: 1000, lock_timeout_s=0.3)
    rc = r.run()
    assert rc == 0, r.log
    assert len(seen) == 1
    base_url = seen[0][3]
    assert base_url.endswith(":40000"), base_url
    assert ":40001" not in base_url, "不得再连封存端口"
    assert r.perf_rec["port_live_db"] == "40000"
    assert r.perf_rec["port_sealed"] == 40001
    assert r.perf_rec["port_drift"] is True
    assert (rp_obj.path / REPLICA_NAME).is_file()
    assert sh.http_ports and all(p == "40000" for p in sh.http_ports), sh.http_ports
    vout = (tmp_path / "out-drift" / "verify-stdout.txt").read_text(encoding="utf-8")
    assert dict((n, ok) for n, _, ok in rs.parse_verify_results(vout))[20] is True


# 替身 perf_ruler（**只替外部依赖・不改判据**）：真发 HTTP 请求到 base_url，200 才落复现件。
# 件名从 REPLICA_NAME（＝perf.FILE_NAMES["replica"] 现读派生）注入・拒改写已存在件。
PERF_STAND_IN = '''import json, pathlib, sys, urllib.request
base_url, model, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
p = pathlib.Path(out_dir) / "__REPLICA__"
if p.exists():
    print("REFUSE_OVERWRITE", file=sys.stderr)
    raise SystemExit(2)
try:
    with urllib.request.urlopen(base_url.rstrip("/") + "/v1/models", timeout=5) as r:
        code = r.status
        r.read()
except Exception as ex:
    print("CONNECT_FAIL %s" % ex, file=sys.stderr)
    raise SystemExit(1)
if code != 200:
    print("HTTP_NOT_200 %s" % code, file=sys.stderr)
    raise SystemExit(1)
p.write_text(json.dumps({"stand_in": True, "base": base_url, "http": code}),
             encoding="utf-8")
print("PERF_OK stand-in base=%s" % base_url)
'''


def _local_fake_engine():
    """本地假引擎（127.0.0.1 临时端口・只回 200）⇒证「端口连得上」而非只比字符串。"""
    import http.server
    import threading

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = b'{"data":[{"id":"stand-in"}]}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def _unlistened_port():
    """取一个已释放的本地端口⇒无监听（复现 ConnectionRefused 形制・不假定 40001 空闲）。"""
    import socket
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def test_carrier_live_port_really_connects_wrong_port_refused(tmp_path, monkeypatch):
    """②真连接臂：现读端口连得上⇒复现件产＋第20项绿；喂封存端口（缺陷注入）⇒拒连⇒第20项红。"""
    cp = _carrier()
    monkeypatch.setattr(rs, "HOST", "127.0.0.1")      # 只连本地假引擎・不连服务器
    srv, live_port = _local_fake_engine()
    try:
        dead_port = _unlistened_port()
        assert dead_port != live_port
        stand_in = tmp_path / "perf_stand_in.py"
        text = PERF_STAND_IN.replace("__REPLICA__", REPLICA_NAME)
        assert "__REPLICA__" not in text, "件名注入未命中"
        stand_in.write_text(text, encoding="utf-8")
        monkeypatch.setattr(cp, "PERF_PATH", stand_in)

        def run_arm(tag, inject_defect):
            rp_obj, _ = _rp_with_enums(tmp_path / ("rp-conn-" + tag))
            # 封存端口改成「无监听端口」⇒复现根因形制：封存值连不上・现读值连得上
            (rp_obj.path / "03-端口.txt").write_text(
                "PORT=%d\n" % dead_port, encoding="utf-8")
            sh = LivePortShell(rp_obj.path, live_port=live_port)
            if inject_defect:
                # 缺陷注入＝把载体读端口改回「封存值」（B-new10 原写法）⇒须被仪器抓住
                monkeypatch.setattr(cp.PerfRestorer, "_port",
                                    lambda self: str(dead_port))
            r = cp.PerfRestorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                                workdir=tmp_path / ("out-conn-" + tag),
                                sleeper=lambda s: None, clock=lambda: 1000,
                                lock_timeout_s=0.3)
            return r.run(), r, rp_obj

        rc_a, ra, rpa = run_arm("live", False)
        assert rc_a == 0, ra.log
        assert (rpa.path / REPLICA_NAME).is_file(), "现读端口连得上⇒复现件须产"
        assert ra.perf_rec["perf_rc"] == 0
        assert ra.perf_rec["port_drift"] is True
        va = (tmp_path / "out-conn-live" / "verify-stdout.txt").read_text(encoding="utf-8")
        assert dict((n, ok) for n, _, ok in rs.parse_verify_results(va))[20] is True

        rc_b, rb, rpb = run_arm("dead", True)
        assert rc_b == 5, rb.log
        assert not (rpb.path / REPLICA_NAME).exists(), "喂错端口⇒不得伪造复现件"
        assert rb.perf_rec["perf_rc"] != 0
        assert "CONNECT_FAIL" in rb.perf_rec["perf_stderr"]
        assert "不伪造" in rb.perf_rec["note"]
        vb = (tmp_path / "out-conn-dead" / "verify-stdout.txt").read_text(encoding="utf-8")
        assert [n for n, _, ok in rs.parse_verify_results(vb) if not ok] == [20]
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.parametrize("bad", ["", None, "abc", "40000x", "   "])
def test_carrier_unreadable_live_port_is_fail_closed(tmp_path, monkeypatch, bad):
    """③现读不可用⇒fail-closed：不退回封存值・不调 perf・不伪造⇒第20项自然红⇒RESTORE_RED。"""
    cp = _carrier()
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-badport")
    sh = LivePortShell(rp_obj.path, live_port=40000)
    # 起服判定那次读到合法端口，钩子那次读到非法值（实例重建竞态形制）⇒隔离出钩子分支
    seq = iter(["40000", bad])
    monkeypatch.setattr(cp.PerfRestorer, "_port", lambda self: next(seq))
    seen = _fake_perf(monkeypatch, rp_obj.path)
    r = cp.PerfRestorer(rp=rp_obj, shell=sh, verify_path=VERIFY_V3,
                        workdir=tmp_path / "out-bad", sleeper=lambda s: None,
                        clock=lambda: 1000, lock_timeout_s=0.3)
    rc = r.run()
    assert rc == 5, r.log
    assert seen == [], "现读不可用不得调 perf（更不得退回封存端口）"
    assert not (rp_obj.path / REPLICA_NAME).exists()
    assert r.perf_rec["perf_rc"] == 127
    assert "LIVE_PORT_UNREADABLE" in r.perf_rec["perf_stderr"]
    assert "不伪造" in r.perf_rec["note"]
    vout = (tmp_path / "out-bad" / "verify-stdout.txt").read_text(encoding="utf-8")
    assert [n for n, _, ok in rs.parse_verify_results(vout) if not ok] == [20]


def test_carrier_record_discloses_port_drift(tmp_path, monkeypatch):
    """④漂移披露进证据件：port_live_db／port_sealed／port_drift 三字段须落盘可核。"""
    cp = _carrier()
    rp_obj, _ = _rp_with_enums(tmp_path / "rp-rec")
    sh = LivePortShell(rp_obj.path, live_port=40000)
    monkeypatch.setattr(rs, "Shell", lambda: sh)
    _fake_perf(monkeypatch, rp_obj.path)
    rc = cp.main(["--restore-point", str(rp_obj.path),
                  "--workdir", str(tmp_path / "out-rec"),
                  "--verify", str(VERIFY_V3), "--with-perf-replica"])
    assert rc == 0
    p = sorted((tmp_path / "out-rec").glob("restore-with-perf-读数-v*.json"))[0]
    rec = json.loads(p.read_text(encoding="utf-8"))
    hook = rec["perf_hook"]
    assert hook["port_live_db"] == "40000"
    assert hook["port_sealed"] == 40001
    assert hook["port_drift"] is True
    assert hook["argv"][3].endswith(":40000")


def test_carrier_port_wiring_ast_gate():
    """⑤门3a 接线硬证：base_url 的端口须由 self._port() 派生；负控＝改回封存值写法须红。"""
    cp = _carrier()
    src = pathlib.Path(cp.__file__).read_text(encoding="utf-8")

    def predicate(text):
        tree = ast.parse(text)
        cls = [n for n in ast.walk(tree)
               if isinstance(n, ast.ClassDef) and n.name == "PerfRestorer"]
        if len(cls) != 1:
            return False
        wait = [n for n in cls[0].body
                if isinstance(n, ast.FunctionDef) and n.name == "_wait_up"]
        if len(wait) != 1:
            return False
        assigns = {}
        for n in ast.walk(wait[0]):
            if isinstance(n, ast.Assign):
                for t in n.targets:
                    if isinstance(t, ast.Name):
                        assigns.setdefault(t.id, []).append(n.value)
        bu = assigns.get("base_url") or []
        if not bu:
            return False
        if "port" not in {x.id for x in ast.walk(bu[0]) if isinstance(x, ast.Name)}:
            return False
        return any(isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute)
                   and c.func.attr == "_port" and isinstance(c.func.value, ast.Name)
                   and c.func.value.id == "self"
                   for v in (assigns.get("port") or []) for c in ast.walk(v))

    assert predicate(src) is True                       # 正控：现态端口由现读DB派生
    old = 'port = (self._port() or "").strip().strip(\'"\')'
    assert old in src, "负控锚串未命中（源码已变・须现读重派）"
    for old_frag, defect in [
            (old, "port = str(self.rp.port())"),
            ('base_url = "http://%s:%s" % (rs.HOST, port)',
             'base_url = "http://%s:%s" % (rs.HOST, self.rp.port())')]:
        mutated = src.replace(old_frag, defect, 1)
        assert mutated != src, "负控替换未命中：%s" % defect
        assert predicate(mutated) is False, "改回封存端口后门仍绿＝恒真门：%s" % defect