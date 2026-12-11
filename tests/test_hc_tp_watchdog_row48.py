"""行48 看门狗测试（AB1 其余脚本派生单・新增件・只读判据源不改）。

判据源：plan v7 §四 GC-W③④（:604-605）／§十一 通用硬规则（:1486）／帽表v3 §一（:21-26）；
派生源＝内部档案目录/20261115-FlashNext提速再分析/探针窗口2-脚本/watchdog-20261115-v3.sh（只读）。
每门正控＋≥2 负控；SIGKILL 缺口以真子进程硬杀实证（非散文声称）。
"""
import ast
import os
_ARCHIVE_ROOT = os.environ.get("SM75_ARCHIVE_ROOT", "/nonexistent-archive（设置 SM75_ARCHIVE_ROOT 以运行内部治理件）")
import pathlib
import signal
import subprocess
import sys
import time

import pytest

from tools import hc_tp_restore_row48 as rs
from tools import hc_tp_watchdog_row48 as wd


# ── 帽值与周期常量（P0-2・判据值原样・不得擅改） ──

def test_hard_stop_cap_is_3000_for_occupy_window():
    assert wd.HARD_STOP_S == 3000
    assert wd.hard_stop_cap(occupy=True, work_sum_s=1450) == 3000


def test_hard_stop_cap_equals_work_sum_for_non_occupy_window():
    # plan v7 §四③：不占卡窗硬停帽＝该窗工作段总和（W0a=1870）
    assert wd.hard_stop_cap(occupy=False, work_sum_s=1870) == 1870
    assert wd.hard_stop_cap(occupy=False, work_sum_s=900) == 900


def test_heartbeat_and_orchestrator_check_periods():
    assert wd.HEARTBEAT_S == 30
    assert wd.ORCH_CHECK_S == 10


def test_self_hard_end_adds_tail_only_for_occupy():
    assert wd.self_hard_end(1000, occupy=True) == 1000 + wd.SELF_TAIL_S
    assert wd.self_hard_end(1000, occupy=False) == 1000


# ── decide 纯判据（正控＋负控） ──

def test_decide_continue_when_alive_fresh_before_deadline():
    assert wd.decide(True, True, now=100, deadline=1000, hard_end=1900,
                     occupy=True) == "CONTINUE"


def test_decide_intervene_when_orchestrator_dead():
    assert wd.decide(False, True, now=100, deadline=1000, hard_end=1900,
                     occupy=True) == "INTERVENE"


def test_decide_intervene_when_heartbeat_stale():
    assert wd.decide(True, False, now=100, deadline=1000, hard_end=1900,
                     occupy=True) == "INTERVENE"


def test_decide_intervene_at_deadline():
    assert wd.decide(True, True, now=1000, deadline=1000, hard_end=1900,
                     occupy=True) == "INTERVENE"


def test_decide_self_stop_after_hard_end():
    assert wd.decide(True, True, now=1901, deadline=1000, hard_end=1900,
                     occupy=True) == "SELF_STOP"


def test_decide_non_occupy_stops_requests_at_deadline_not_restore():
    assert wd.decide(True, True, now=1870, deadline=1870, hard_end=1870,
                     occupy=False) == "STOP_REQUESTS"
    assert wd.intervention_action(occupy=False) == "STOP_REQUESTS"
    assert wd.intervention_action(occupy=True) == "RESTORE_ROW48"


# ── 编排器 fail-closed 门（pid 死则拒开・GC-W③） ──

def test_orchestrator_gate_rejects_missing_pid_file(tmp_path):
    ok, why = wd.orchestrator_gate(tmp_path / "watchdog.pid")
    assert ok is False
    assert "pid" in why.lower()


def test_orchestrator_gate_rejects_dead_pid(tmp_path):
    p = tmp_path / "watchdog.pid"
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait()
    p.write_text(str(child.pid), encoding="utf-8")
    ok, why = wd.orchestrator_gate(p)
    assert ok is False
    assert why


def test_orchestrator_gate_rejects_garbage_pid(tmp_path):
    p = tmp_path / "watchdog.pid"
    p.write_text("not-a-pid\n", encoding="utf-8")
    ok, _ = wd.orchestrator_gate(p)
    assert ok is False


def test_orchestrator_gate_accepts_live_pid(tmp_path):
    p = tmp_path / "watchdog.pid"
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        p.write_text(str(child.pid), encoding="utf-8")
        ok, why = wd.orchestrator_gate(p)
        assert ok is True, why
    finally:
        child.kill()
        child.wait()


def test_orchestrator_gate_rejects_empty_pid_file(tmp_path):
    p = tmp_path / "watchdog.pid"
    p.write_text("", encoding="utf-8")
    ok, _ = wd.orchestrator_gate(p)
    assert ok is False


# ── 心跳 ──

def test_heartbeat_roundtrip_and_age(tmp_path):
    p = tmp_path / "window-heartbeat.txt"
    wd.write_heartbeat(p, now=5000)
    assert wd.heartbeat_age(p, now=5030) == 30
    assert wd.heartbeat_fresh(p, now=5030) is True


def test_heartbeat_stale_beyond_threshold(tmp_path):
    p = tmp_path / "window-heartbeat.txt"
    wd.write_heartbeat(p, now=5000)
    assert wd.heartbeat_fresh(p, now=5000 + wd.HB_STALE_S) is False


def test_heartbeat_missing_is_not_fresh(tmp_path):
    assert wd.heartbeat_age(tmp_path / "absent.txt", now=1) is None
    assert wd.heartbeat_fresh(tmp_path / "absent.txt", now=1) is False


# ── flock 串行（跨进程・window.lock / restore.lock） ──

def test_filelock_blocks_second_holder_cross_process(tmp_path):
    lock_path = tmp_path / "restore.lock"
    code = (
        "import sys, time;"
        "sys.path.insert(0, %r);"
        "from tools import hc_tp_watchdog_row48 as wd;"
        "h = wd.FileLock(%r, timeout_s=5);"
        "h.acquire(); print('HELD', flush=True); time.sleep(6); h.release()"
        % (str(wd.REPO_ROOT), str(lock_path))
    )
    child = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE,
                             text=True)
    try:
        assert child.stdout.readline().strip() == "HELD"
        with pytest.raises(wd.LockTimeout):
            wd.FileLock(lock_path, timeout_s=0.4).acquire()
    finally:
        child.kill()
        child.wait()


def test_filelock_reacquirable_after_release(tmp_path):
    lock_path = tmp_path / "window.lock"
    h = wd.FileLock(lock_path, timeout_s=1)
    h.acquire()
    h.release()
    h2 = wd.FileLock(lock_path, timeout_s=1)
    h2.acquire()
    h2.release()


def test_filelock_context_manager_releases_on_exception(tmp_path):
    lock_path = tmp_path / "window.lock"
    with pytest.raises(ValueError):
        with wd.FileLock(lock_path, timeout_s=1):
            raise ValueError("boom")
    h = wd.FileLock(lock_path, timeout_s=0.5)
    h.acquire()
    h.release()


# ── SIGKILL 不执行 trap ⇒ 狗兜底（GC-W④・真子进程实证） ──

@pytest.mark.skipif(not hasattr(signal, "SIGKILL") and os.name != "nt",
                    reason="须能硬杀子进程")
def test_hard_kill_does_not_run_trap_so_watchdog_must_cover(tmp_path):
    marker = tmp_path / "trap-ran.txt"
    code = (
        "import signal, sys, time, pathlib;"
        "m = pathlib.Path(%r);"
        "signal.signal(signal.SIGTERM, lambda *a: m.write_text('TRAP', encoding='utf-8'));"
        "print('READY', flush=True); time.sleep(30)" % str(marker)
    )
    child = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE,
                             text=True)
    try:
        assert child.stdout.readline().strip() == "READY"
        wd.hard_kill(child.pid)
        child.wait(timeout=10)
        # 硬杀不执行任何 handler ⇒ trap 缺口成立（Windows TerminateProcess 同语义）
        assert not marker.exists(), "硬杀竟执行了 trap ⇒ 本负控前提不成立"
        # 狗兜底：编排器进程消失 ⇒ decide 必判介入（不得 CONTINUE）
        assert wd.decide(False, True, now=100, deadline=1000, hard_end=1900,
                         occupy=True) == "INTERVENE"
        assert wd.SIGKILL_FALLBACK == "watchdog"
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()


# ── 端口实读不写死（派生源 v3 修一处实机缺陷） ──

def test_instance_port_is_read_live_not_hardcoded():
    seen = []

    class Probe:
        def instance_port(self):
            seen.append(1)
            return "40002"

    assert wd.read_instance_port(Probe()) == "40002"
    assert seen == [1]


def test_read_instance_port_rejects_non_numeric():
    class Probe:
        def instance_port(self):
            return ""

    with pytest.raises(wd.WatchdogError):
        wd.read_instance_port(Probe())


# ── Watchdog.tick 行为（注入假 probe・不连服务器） ──

class FakeProbe:
    def __init__(self, replicas="0/0", port="40001", http="000", restore_rc=0):
        self.replicas = replicas
        self.port = port
        self.http = http
        self.restore_rc = restore_rc
        self.restore_calls = 0
        self.hb_during_restore = []

    def replicas_ready(self):
        return self.replicas

    def instance_port(self):
        return self.port

    def models_http(self, port):
        return self.http

    def restore(self):
        self.restore_calls += 1
        return self.restore_rc


def _dead_pid():
    c = subprocess.Popen([sys.executable, "-c", "pass"])
    c.wait()
    return c.pid


def make_wd(tmp_path, probe, now, deadline=1000, occupy=True, alive=True,
            hb_age=0, lock_timeout_s=0.3):
    (tmp_path / "window.pid").write_text(
        str(os.getpid()) if alive else str(_dead_pid()), encoding="utf-8")
    wd.write_heartbeat(tmp_path / "window-heartbeat.txt", now=now - hb_age)
    return wd.Watchdog(workdir=tmp_path, deadline=deadline, occupy=occupy,
                       probe=probe, clock=lambda: now,
                       lock_timeout_s=lock_timeout_s)


def test_tick_continues_when_healthy(tmp_path):
    w = make_wd(tmp_path, FakeProbe(), now=100)
    assert w.tick() == "CONTINUE"


def test_tick_restores_when_orchestrator_dead(tmp_path):
    p = FakeProbe()
    w = make_wd(tmp_path, p, now=100, alive=False)
    assert w.tick() == "RESTORED"
    assert p.restore_calls == 1


def test_tick_done_ok_when_already_up_and_200(tmp_path):
    p = FakeProbe(replicas="1/1", http="200")
    w = make_wd(tmp_path, p, now=100, alive=False)
    assert w.tick() == "DONE_OK"
    assert p.restore_calls == 0


def test_tick_keeps_waiting_when_up_but_not_200(tmp_path):
    p = FakeProbe(replicas="1/1", http="503")
    w = make_wd(tmp_path, p, now=100, alive=False)
    assert w.tick() == "WAIT_UP"
    assert p.restore_calls == 0


def test_tick_alerts_when_restore_fails(tmp_path):
    p = FakeProbe(restore_rc=4)
    w = make_wd(tmp_path, p, now=100, alive=False)
    assert w.tick() == "ALERT_RESTORE_FAIL"
    assert (tmp_path / "ALERT-看门狗恢复失败.txt").exists()


def test_tick_non_occupy_never_restores(tmp_path):
    p = FakeProbe()
    w = make_wd(tmp_path, p, now=1870, deadline=1870, occupy=False)
    assert w.tick() == "STOP_REQUESTS"
    assert p.restore_calls == 0


def test_tick_self_stop_writes_alert_if_row_not_up(tmp_path):
    p = FakeProbe()
    w = make_wd(tmp_path, p, now=1000 + wd.SELF_TAIL_S + 1)
    assert w.tick() == "SELF_STOP"
    assert p.restore_calls == 0


def test_tick_refreshes_heartbeat_each_iteration(tmp_path):
    w = make_wd(tmp_path, FakeProbe(), now=7000)
    w.tick()
    assert wd.heartbeat_age(tmp_path / "watchdog-heartbeat.txt", now=7000) == 0


def test_restore_is_serialized_under_restore_lock(tmp_path):
    p = FakeProbe()
    w = make_wd(tmp_path, p, now=100, alive=False)
    holder = wd.FileLock(tmp_path / "restore.lock", timeout_s=1)
    holder.acquire()
    try:
        with pytest.raises(wd.LockTimeout):
            w.tick()
        assert p.restore_calls == 0
    finally:
        holder.release()
    assert w.tick() == "RESTORED"


def test_long_restore_wait_refreshes_window_heartbeat(tmp_path):
    # 派生源 v1→v2 修的实机缺陷：trap 调恢复时不刷心跳⇒狗判陈旧而抢恢复
    hb = tmp_path / "window-heartbeat.txt"
    ticks = iter([1000, 1010, 1020, 1030])
    w = wd.Watchdog(workdir=tmp_path, deadline=5000, occupy=True,
                    probe=FakeProbe(), clock=lambda: next(ticks))
    assert w.wait_engine_up(timeout_s=30, poll_s=10, sleeper=lambda s: None) is False
    assert int(hb.read_text(encoding="utf-8")) == 1030
    assert w.hb_refresh_count >= 3


def test_wait_engine_up_times_out_fail_closed(tmp_path):
    w = wd.Watchdog(workdir=tmp_path, deadline=5000, occupy=True,
                    probe=FakeProbe(replicas="0/0"), clock=lambda: 1000)
    assert w.wait_engine_up(timeout_s=0, poll_s=1, sleeper=lambda s: None) is False


def test_wait_engine_up_succeeds_on_running_and_200(tmp_path):
    w = wd.Watchdog(workdir=tmp_path, deadline=5000, occupy=True,
                    probe=FakeProbe(replicas="1/1", http="200"),
                    clock=lambda: 1000)
    assert w.wait_engine_up(timeout_s=30, poll_s=1, sleeper=lambda s: None) is True


def test_sigkill_fallback_path_is_named_in_module_doc():
    assert "SIGKILL" in wd.__doc__
    assert "SIGHUP" in wd.__doc__


# ── B-new1 修批②：--verify 透传口（兜底恢复须能跑执行期权威 v3／24 项） ──
# 推导链：本件是**已接线 CLI**（__main__），故它是 SIGKILL/SIGHUP 缺口下兜底恢复的执行载体；
#   原五选项无 --verify ⇒ 即便窗口令钉死 v3 也传不进兜底路径（restore 无 env 覆盖口）。
#   修法＝增 --verify 并透传进 restore_cmd；不传时落 restore 自己的新默认（单一真源・免两处漂移）。

VERIFY_V3 = pathlib.Path(
    f"{_ARCHIVE_ROOT}/20261118-仪器轨/"
    "verify-restore-行48-20261117-v3.py")


def _main_capture(tmp_path, monkeypatch, extra_argv):
    """跑 wd.main 但截住 ServerProbe/Watchdog ⇒ 不起进程、不连网、不跑恢复。"""
    seen = {}

    class Probe:
        def __init__(self, restore_cmd, **kw):
            seen["cmd"] = list(restore_cmd)
            seen["probe_kw"] = kw

    class Dog:
        def __init__(self, workdir, deadline, occupy, probe, **kw):
            seen["workdir"] = workdir
            seen["deadline"] = deadline
            seen["occupy"] = occupy
            self.hard_end = wd.self_hard_end(deadline, occupy)

        def run(self, sleeper=None):
            return 0

    monkeypatch.setattr(wd, "ServerProbe", Probe)
    monkeypatch.setattr(wd, "Watchdog", Dog)
    argv = ["--workdir", str(tmp_path), "--deadline", "1000",
            "--restore-point", str(tmp_path / "rp")] + list(extra_argv)
    rc = wd.main(argv)
    return rc, seen


def test_main_declares_verify_option():
    tree = ast.parse(pathlib.Path(wd.__file__).read_text(encoding="utf-8"))
    mains = [n for n in ast.walk(tree)
             if isinstance(n, ast.FunctionDef) and n.name == "main"]
    assert len(mains) == 1
    opts = []
    for node in ast.walk(mains[0]):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
                and node.func.attr == "add_argument" and node.args \
                and isinstance(node.args[0], ast.Constant):
            opts.append(node.args[0].value)
    assert "--verify" in opts, "CLI 无 --verify 口 ⇒ 兜底路径无法钉执行期权威仪器"
    assert opts == ["--workdir", "--deadline", "--occupy", "--work-sum",
                    "--restore-point", "--verify"], opts


def test_main_passes_verify_through_to_restore_cmd(tmp_path, monkeypatch):
    target = str(tmp_path / "指定仪器.py")
    rc, seen = _main_capture(tmp_path, monkeypatch, ["--verify", target])
    assert rc == 0
    cmd = seen["cmd"]
    assert "--verify" in cmd, cmd
    assert cmd[cmd.index("--verify") + 1] == target, cmd


def test_main_verify_arms_differ_only_by_the_two_tokens(tmp_path, monkeypatch):
    # 等长负控：传/不传两臂的 restore_cmd 只许差 ["--verify", <路径>] 两个 token
    target = str(tmp_path / "指定仪器.py")
    _, with_arm = _main_capture(tmp_path, monkeypatch, ["--verify", target])
    _, without_arm = _main_capture(tmp_path, monkeypatch, [])
    assert with_arm["cmd"] == without_arm["cmd"] + ["--verify", target]


def test_main_without_verify_falls_back_to_restore_default_v3(tmp_path, monkeypatch):
    # 不传 ⇒ 不加旗标（默认值单一真源在 restore）；且该默认须解析到 v3／24 项
    _, seen = _main_capture(tmp_path, monkeypatch, [])
    assert "--verify" not in seen["cmd"], seen["cmd"]
    default = pathlib.Path(wd.REPO_ROOT).parent / rs.DEFAULT_VERIFY
    assert default.exists(), default
    assert default.resolve() == VERIFY_V3.resolve()
    assert rs.expected_verify_items(default) == 24


def test_main_bad_verify_path_is_passed_through_not_dropped(tmp_path, monkeypatch):
    # 负控：坏路径不得被静默丢弃（丢弃＝回落默认＝掩盖调用方错误）；
    #   fail-closed 由 restore 侧承载（见 test_restorer_missing_verify_path_is_red_fail_closed）
    bad = str(tmp_path / "并不存在的仪器.py")
    rc, seen = _main_capture(tmp_path, monkeypatch, ["--verify", bad])
    assert rc == 0
    cmd = seen["cmd"]
    assert "--verify" in cmd and cmd[cmd.index("--verify") + 1] == bad, cmd


def test_main_verify_flag_is_documented_in_usage():
    assert "--verify" in wd.__doc__, "用法行未披露新口 ⇒ 调用方无从知道可钉仪器"
    assert "3000" in wd.__doc__