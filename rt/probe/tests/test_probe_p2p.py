"""P2P 测试：探针 P2P 能力矩阵＋topology（mock pynvml / mock subprocess）、env 默认开与随帧上报。

运行：python -I tests/test_probe_p2p.py（stdlib，无 pytest；Windows Git Bash / 容器内均可）
"""
import os
import subprocess
import sys
import tempfile
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import probe_core  # noqa: E402

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS" if cond else "FAIL") + f" | {name}" + (f" | {detail}" if detail and not cond else ""))


# ---------- 假 NVML（3 卡；常量故意用 tuple 验证 pynvml 版本兜底） ----------

class NVMLError(Exception):
    pass


class FakeNvml:
    NVML_P2P_CAPS_INDEX_READ = (0,)
    NVML_P2P_CAPS_INDEX_WRITE = (1,)
    calls = []

    @staticmethod
    def nvmlInit():
        pass

    @staticmethod
    def nvmlShutdown():
        pass

    @staticmethod
    def nvmlDeviceGetCount():
        return 3

    @staticmethod
    def nvmlDeviceGetHandleByIndex(i):
        return i

    @classmethod
    def nvmlDeviceGetP2PStatus(cls, a, b, cap):
        cls.calls.append((a, b, cap))
        if (a, b) == (1, 2):
            return 3  # 非 0：不可用档，原样保留
        if (a, b, cap) == (2, 0, 1):
            raise NVMLError("p2p status unavailable")  # 异常 → None
        return 0  # 0 = 支持


class PlainConstNvml(FakeNvml):
    """非常量 tuple 的 pynvml（int 常量）分支。"""
    NVML_P2P_CAPS_INDEX_READ = 0
    NVML_P2P_CAPS_INDEX_WRITE = 1
    calls = []


class NvmlHost:
    """NvmlSampler 的最小替身：collect_p2p 只读 .n / .available。"""
    def __init__(self, n=FakeNvml, available=True):
        self.n = n
        self.available = available


class FakeProc:
    def __init__(self, stdout, stderr="", returncode=0):
        self.stdout, self.stderr, self.returncode = stdout, stderr, returncode


def ok_run(calls):
    def run(cmd, **kwargs):
        calls.append((cmd, kwargs))
        return FakeProc("TOPO " + " ".join(cmd[2:]) + "\n")
    return run


# ---------- ① collect_p2p：条数/字段/0/非 0/异常 None/tuple 兜底 ----------

FakeNvml.calls = []
rows = probe_core.collect_p2p(NvmlHost(FakeNvml, True), log=lambda *a: None)
pairs = sorted((r["source"], r["target"]) for r in rows)
by_pair = {(r["source"], r["target"]): r for r in rows}
check("① 矩阵条数 N*(N-1)=6", len(rows) == 6, str(len(rows)))
check("① 有序卡对齐全 i≠j", pairs == sorted((i, j) for i in range(3) for j in range(3) if i != j), str(pairs))
check("① 字段齐 source/target/read/write", all(set(r) == {"source", "target", "read", "write"} for r in rows),
      str(rows[:1]))
check("① 0=支持保留", by_pair[(0, 1)]["read"] == 0 and by_pair[(0, 1)]["write"] == 0, str(by_pair.get((0, 1))))
check("① 非 0 原样保留", by_pair[(1, 2)]["read"] == 3 and by_pair[(1, 2)]["write"] == 3, str(by_pair.get((1, 2))))
check("① 异常→None 且同对另一字段仍在",
      by_pair[(2, 0)]["write"] is None and by_pair[(2, 0)]["read"] == 0, str(by_pair.get((2, 0))))
check("① tuple 常量兜底：传 int 0/1",
      bool(FakeNvml.calls) and all(type(c[2]) is int and c[2] in (0, 1) for c in FakeNvml.calls),
      str(FakeNvml.calls[:3]))
check("① int 常量分支同样可用", len(probe_core.collect_p2p(NvmlHost(PlainConstNvml, True), log=lambda *a: None)) == 6)
check("① 无 NVML→[]", probe_core.collect_p2p(NvmlHost(None, False), log=lambda *a: None) == [])

# ---------- ② collect_topology：4 键＋command 串＋缺命令/超时不抛 ----------

calls = []
with mock.patch.object(probe_core.subprocess, "run", side_effect=ok_run(calls)):
    topo = probe_core.collect_topology()
check("② 4 键 matrix/read/write/pcie", set(topo) == {"matrix", "read", "write", "pcie"}, str(set(topo)))
check("② command 串",
      [topo[k]["command"] for k in ("matrix", "read", "write", "pcie")] ==
      ["nvidia-smi topo -m", "nvidia-smi topo -p2p r", "nvidia-smi topo -p2p w", "nvidia-smi topo -p2p p"],
      str([topo[k]["command"] for k in topo]))
check("② output/error/exitCode 形状",
      all(set(topo[k]) == {"command", "output", "error", "exitCode"} for k in topo), str(topo.get("read")))
check("② timeout=3 传入", len(calls) == 4 and all(c[1].get("timeout") == 3 for c in calls), str(calls[:1]))
check("② output 按命令回填",
      topo["matrix"]["output"] == "TOPO -m\n" and topo["read"]["output"] == "TOPO -p2p r\n",
      str(topo.get("matrix")))

with mock.patch.object(probe_core.subprocess, "run", side_effect=FileNotFoundError("nvidia-smi not found")):
    topo_missing = probe_core.collect_topology()
check("② 缺命令→4 键均带 error 不抛",
      set(topo_missing) == {"matrix", "read", "write", "pcie"} and
      all(v.get("error") and "nvidia-smi" in v.get("command", "") and "exitCode" not in v
          for v in topo_missing.values()), str(topo_missing.get("matrix")))


def timeout_run(cmd, **kwargs):
    if cmd[-1] == "w":
        raise subprocess.TimeoutExpired(cmd, 3)
    return FakeProc("ok\n")


with mock.patch.object(probe_core.subprocess, "run", side_effect=timeout_run):
    topo_to = probe_core.collect_topology()
check("② 超时→该键 error 其余正常",
      bool(topo_to["write"].get("error")) and "output" not in topo_to["write"]
      and topo_to["matrix"]["output"] == "ok\n" and topo_to["read"]["exitCode"] == 0,
      str(topo_to.get("write")))

# ---------- ③ env 开关：默认 1，显式 0 关 ----------

check("③ env 未设 SM75_PROBE_P2P → 开", probe_core.env_from_os({})["p2p"] is True)
check("③ SM75_PROBE_P2P=1 → 开", probe_core.env_from_os({"SM75_PROBE_P2P": "1"})["p2p"] is True)
check("③ SM75_PROBE_P2P=0 → 关", probe_core.env_from_os({"SM75_PROBE_P2P": "0"})["p2p"] is False)

# ---------- ④ 随帧上报：默认开（采一次缓存）/ env 0 不附 / 无 NVML 空不崩 ----------

WORK = tempfile.mkdtemp(prefix="t211-")


class DummyAdapter:
    def new_state(self):
        return {}

    def collect(self, url, key, state):
        return {"model": "m", "up": False, "capabilities": {}}


def make_env(**over):
    e = {"SM75_ENGINE_RUNTIME": "sm75", "SM75_ENGINE_URL": "http://127.0.0.1:1",
         "SM75_PROBE_P8_CMD_FILE": os.path.join(WORK, "cmd.json"),
         "SM75_PROBE_PSTATE_STATE_FILE": os.path.join(WORK, "state.json"),
         "SM75_PROBE_CMD_LOG": os.path.join(WORK, "cmdlog.jsonl")}
    e.update(over)
    return probe_core.env_from_os(e)


calls_ok = []
with mock.patch.dict(sys.modules, {"pynvml": FakeNvml}), \
        mock.patch.object(probe_core.subprocess, "run", side_effect=ok_run(calls_ok)):
    probe = probe_core.Probe(make_env(), DummyAdapter(), log=lambda *a: None)
    frame = probe.build_frame([], [])
    frame2 = probe.build_frame([], [])
check("④ 默认 env：frame 带 p2p 矩阵 6 条", len(frame.get("p2p") or []) == 6, str(frame.get("p2p")))
check("④ frame 带 topology 4 键",
      set(frame.get("topology") or {}) == {"matrix", "read", "write", "pcie"}, str(frame.get("topology")))
check("④ 启动采一次缓存：两帧同对象且 subprocess 仅 4 次",
      frame2["p2p"] is frame["p2p"] and len(calls_ok) == 4, f"calls={len(calls_ok)}")

calls_off = []
with mock.patch.dict(sys.modules, {"pynvml": FakeNvml}), \
        mock.patch.object(probe_core.subprocess, "run", side_effect=ok_run(calls_off)):
    probe0 = probe_core.Probe(make_env(SM75_PROBE_P2P="0"), DummyAdapter(), log=lambda *a: None)
    frame0 = probe0.build_frame([], [])
check("④ env 0：p2p [] / topology {} 且不跑 nvidia-smi",
      frame0["p2p"] == [] and frame0["topology"] == {} and len(calls_off) == 0, f"calls={len(calls_off)}")

calls_no = []
with mock.patch.dict(sys.modules, {"pynvml": None}), \
        mock.patch.object(probe_core.subprocess, "run", side_effect=ok_run(calls_no)):
    probe_no = probe_core.Probe(make_env(), DummyAdapter(), log=lambda *a: None)
    frame_no = probe_no.build_frame([], [])
check("④ 无 pynvml：p2p [] / topology {} 不崩且不跑 nvidia-smi",
      probe_no.nvml.available is False and frame_no["p2p"] == [] and frame_no["topology"] == {}
      and len(calls_no) == 0, f"calls={len(calls_no)}")

print(f"\n== P2P 汇总: {len(PASS)} PASS / {len(FAIL)} FAIL ==")
if FAIL:
    print("失败项:", FAIL)
sys.exit(1 if FAIL else 0)
