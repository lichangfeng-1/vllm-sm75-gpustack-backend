"""测试：CommandHandler 实接（命令文件原子写＋回执）与 power 段读 state 文件。

运行：python -I tests/test_probe_commands.py（stdlib，无 pytest；Windows Git Bash / 容器内均可）
"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import probe_core  # noqa: E402

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS" if cond else "FAIL") + f" | {name}" + (f" | {detail}" if detail and not cond else ""))


WORK = tempfile.mkdtemp(prefix="w8b-")
CMD = os.path.join(WORK, "cmd.json")
STATE = os.path.join(WORK, "state.json")


def read_cmd():
    with open(CMD, encoding="utf-8") as f:
        return json.loads(f.read())


class DummyAdapter:
    def new_state(self):
        return {}


def make_probe(**over):
    e = {"SM75_ENGINE_RUNTIME": "sm75", "SM75_ENGINE_URL": "http://127.0.0.1:1",
         "SM75_PROBE_P8_CMD_FILE": CMD, "SM75_PROBE_PSTATE_STATE_FILE": STATE,
         "SM75_PROBE_CMD_LOG": os.path.join(WORK, "cmdlog.jsonl")}
    e.update(over)
    env = probe_core.env_from_os(e)
    return probe_core.Probe(env, DummyAdapter(), log=lambda *a: None)


# ---------- ① 实接：p8 / active / set_idle_timeout ----------

p = make_probe()
r = p.commands.execute({"id": "a1", "op": "p8", "args": {}})
doc = read_cmd()
check("① p8 回执 ok＋written", r["ok"] and r["result"]["written"] == "p8", str(r))
check("① p8 命令文件 action/id/ts", doc["action"] == "p8" and doc["id"] == "a1" and "ts" in doc, str(doc))

r = p.commands.execute({"id": "a2", "op": "active"})
doc = read_cmd()
check("① active 实接", r["ok"] and doc["action"] == "active" and doc["id"] == "a2", f"{r} {doc}")

r = p.commands.execute({"id": "a3", "op": "set_idle_timeout", "args": {"seconds": 3600}})
doc = read_cmd()
check("① set_idle_timeout→config", r["ok"] and doc["action"] == "config" and doc["idle_timeout_s"] == 3600
      and r["result"]["idle_timeout_s"] == 3600, f"{r} {doc}")
check("① 原子写无 .tmp 残留", not os.path.exists(CMD + ".tmp"))

# ---------- ② 校验与失败面 ----------

os.remove(CMD)
for bad_secs in (5, 86401, 0, -10, 30.5, "1800", None, True):
    r = p.commands.execute({"id": "b", "op": "set_idle_timeout", "args": {"seconds": bad_secs}})
    if r["ok"] or r.get("error") != "invalid_seconds":
        check(f"② 越界/非法 seconds={bad_secs!r} 拒绝", False, str(r))
        break
else:
    check("② 越界/非法 seconds 全部拒绝(invalid_seconds)", not os.path.exists(CMD))
check("② 30/86400 边界放行", p.commands.execute({"id": "e", "op": "set_idle_timeout",
      "args": {"seconds": 30}})["ok"] and read_cmd()["idle_timeout_s"] == 30)

r = p.commands.execute({"id": "u", "op": "rm -rf /", "args": {}})
check("② 未知 op 拒绝", r["ok"] is False and "unknown op" in r.get("error", ""), str(r))

r = p.commands.execute({"id": "w", "op": "p8"})  # 命令目录不存在 → 写失败 ok=false 不抛
ph = probe_core.CommandHandler(os.path.join(WORK, "x.jsonl"), os.path.join(WORK, "no-such-dir", "c.json"))
r = ph.execute({"id": "w", "op": "p8"})
check("② 写文件异常回执 ok=false", r["ok"] is False and "write failed" in r.get("error", ""), str(r))

# ---------- ③ stub 回退（SM75_PROBE_P8_STUB=1） ----------

if os.path.exists(CMD):
    os.remove(CMD)
ps = make_probe(**{"SM75_PROBE_P8_STUB": "1"})
r = ps.commands.execute({"id": "s1", "op": "p8", "args": {}})
lines = [json.loads(l) for l in open(os.path.join(WORK, "cmdlog.jsonl"), encoding="utf-8")]
check("③ stub 模式不写命令文件", r["ok"] and r["result"].get("accepted_stub") and not os.path.exists(CMD), str(r))
check("③ stub 模式写 CMD_LOG JSONL", len(lines) == 1 and lines[0]["op"] == "p8", str(lines))

# ---------- ④ power 段读 state 文件 ----------

with open(STATE, "w", encoding="utf-8") as f:
    f.write('{"mode":"idle","idle_timeout":60,"idle_remaining":12,"util":0,"low":8,"high":16,"updated":1}\n')
pf = make_probe()._power_frame(False)
check("④ state=idle 映射", pf["state"] == "idle" and pf["idle_timeout_s"] == 60 and pf["idle_remaining_s"] == 12
      and pf["mode"] == "pstate" and pf["pstate_low"] == 8 and pf["pstate_high"] == 16, str(pf))

with open(STATE, "w", encoding="utf-8") as f:
    f.write('{"mode":"active","idle_timeout":1800,"idle_remaining":1799,"util":50,"updated":2}\n')
pf = make_probe()._power_frame(True)
check("④ state=active 映射", pf["state"] == "active" and pf["idle_remaining_s"] == 1799, str(pf))

os.remove(STATE)
pf = make_probe()._power_frame(False)
check("④ 缺 state 文件容错(state=null)", pf["state"] is None and pf["idle_remaining_s"] is None
      and pf["idle_timeout_s"] == 1800.0, str(pf))

with open(STATE, "w", encoding="utf-8") as f:
    f.write("{broken json")
pf = make_probe()._power_frame(False)
check("④ 损坏 state 文件容错", pf["state"] is None, str(pf))

with open(STATE, "w", encoding="utf-8") as f:
    f.write('{"mode":"starting","idle_timeout":30,"updated":3}\n')
pf = make_probe()._power_frame(False)
check("④ 未知 mode→pending", pf["state"] == "pending", str(pf))

pf = make_probe(**{"POWER_MODE": "lock", "PSTATE_LOW": "6", "PSTATE_HIGH": "15",
                   "SM75_PROBE_PSTATE_STATE_FILE": os.path.join(WORK, "none.json")})._power_frame(False)
check("④ POWER_MODE/PSTATE_LOW/HIGH env 生效", pf["mode"] == "lock" and pf["pstate_low"] == 6
      and pf["pstate_high"] == 15, str(pf))

pst = make_probe(**{"SM75_PROBE_P8_STUB": "1"})._power_frame(True)
check("④ stub 模式保留旧 power 桩", pst["state"] == "active" and pst["idle_remaining_s"] is None, str(pst))

print(f"\n== 命令测试汇总: {len(PASS)} PASS / {len(FAIL)} FAIL ==")
if FAIL:
    print("失败项:", FAIL)
sys.exit(1 if FAIL else 0)
