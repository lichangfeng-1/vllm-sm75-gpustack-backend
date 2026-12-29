"""model_access 测试：帧顶层 model_access（默认接入参数上报，不含 Key 值）。

运行：python -I tests/test_probe_model_access.py（stdlib，无 pytest；Windows Git Bash / 容器内均可）
覆盖：URL 归一化（尾斜杠/无 /v1/已含 /v1/非法）、env 缺失→null、model 回退链、
      hasKey true/false、帧不泄 Key、SM75_PROBE_MODEL_ACCESS=0、Probe.build_frame 集成。
"""
import json
import os
import sys
import tempfile
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import urllib.parse

import probe_core  # noqa: E402

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("PASS" if cond else "FAIL") + f" | {name}" + (f" | {detail}" if detail and not cond else ""))


# 测试常量：假 Key（仅用于断言 hasKey 与"帧不含 Key 值"，非真实凭据）
TEST_KEY = "sk-model-probe-test-constant-not-real"


def base_env(**over):
    """直接构造 env 字典（不经 env_from_os）用于 build_model_access 单测。"""
    e = {"engine_url": "http://192.0.2.10:40001", "engine_id": "id-fallback",
         "engine_model": "", "engine_key": "", "model_access": True}
    e.update(over)
    return e


# ---------- ① URL 归一化 ----------

n = probe_core.normalize_model_base_url
check("① 无 /v1 → 追 /v1（验收例）",
      n("http://192.0.2.10:40001") == "http://192.0.2.10:40001/v1",
      str(n("http://192.0.2.10:40001")))
check("① 尾斜杠去掉再补 /v1",
      n("http://192.0.2.10:40001/") == "http://192.0.2.10:40001/v1",
      str(n("http://192.0.2.10:40001/")))
check("① 已有 /v1 不重复加",
      n("http://192.0.2.10:40001/v1") == "http://192.0.2.10:40001/v1",
      str(n("http://192.0.2.10:40001/v1")))
check("① /v1/ 尾斜杠 → /v1",
      n("http://192.0.2.10:40001/v1/") == "http://192.0.2.10:40001/v1",
      str(n("http://192.0.2.10:40001/v1/")))
check("① 前缀路径保留并补 /v1",
      n("https://host.example:8443/openai") == "https://host.example:8443/openai/v1",
      str(n("https://host.example:8443/openai")))
check("① 非法 URL → None",
      all(n(x) is None for x in ("", "   ", "not-a-url", "ftp://host:1", "http://",
                                 "http://host:abc", "http://:40001", None)))

# ---------- ② model_access 正常形态与固定字段 ----------

acc = probe_core.build_model_access(base_env(engine_model="env-model"), ts=1798292000.123)
check("② 正常返回 dict（非 null）", isinstance(acc, dict), str(acc))
check("② 固定字段逐字一致",
      acc and acc["provider"] == "gpustack-engine" and acc["name"] == "GPUStack 引擎"
      and acc["api"] == "openai-completions" and acc["source"] == "probe", str(acc))
check("② baseUrl 归一化为 /v1", acc and acc["baseUrl"] == "http://192.0.2.10:40001/v1",
      str(acc and acc.get("baseUrl")))
check("② models 列表＋字段齐（8 键）",
      acc and acc["models"] == ["env-model"]
      and set(acc) == {"provider", "name", "api", "baseUrl", "models", "hasKey", "source", "updatedAt"},
      str(sorted(acc) if acc else acc))
check("② updatedAt 用传入 ts 且 float", acc and acc["updatedAt"] == 1798292000.123
      and isinstance(acc["updatedAt"], float), str(acc and acc.get("updatedAt")))

# ---------- ③ model 回退链：ENV_MODEL → frame_model → ENGINE_ID → null ----------

a_env = probe_core.build_model_access(
    base_env(engine_model="env-model", engine_id="id-x"), frame_model="metrics-model")
check("③ 优先 SM75_ENGINE_MODEL（其余不回填）", a_env and a_env["models"] == ["env-model"],
      str(a_env and a_env.get("models")))
a_frame = probe_core.build_model_access(base_env(engine_id="id-x"), frame_model="metrics-model")
check("③ 无 env 模型 → 回退 /metrics frame_model", a_frame and a_frame["models"] == ["metrics-model"],
      str(a_frame and a_frame.get("models")))
a_id = probe_core.build_model_access(base_env(engine_id="id-x"))
check("③ 无 env/frame 模型 → 回退 SM75_ENGINE_ID", a_id and a_id["models"] == ["id-x"])
a_dup = probe_core.build_model_access(base_env(engine_model="m1"), frame_model="m1")
check("③ 去重保序：同值只留一项", a_dup and a_dup["models"] == ["m1"], str(a_dup and a_dup.get("models")))
a_ws = probe_core.build_model_access(base_env(engine_model="  m1  "), frame_model="m1")
check("③ 空串/空白过滤＋strip", a_ws and a_ws["models"] == ["m1"], str(a_ws and a_ws.get("models")))
a_none = probe_core.build_model_access(base_env(engine_id="unknown"), frame_model="")
check("③ 全缺/占位 unknown → None", a_none is None, str(a_none))

# ---------- ④ env 缺失 / 非法 → null（不抛异常、不造默认值） ----------

e_missing_url = probe_core.env_from_os({"SM75_ENGINE_MODEL": "m", "SM75_ENGINE_ID": "e"})
check("④ SM75_ENGINE_URL 缺失 → env 标记未设置", e_missing_url["engine_url_set"] is False)
check("④ SM75_ENGINE_URL 缺失 → model_access=None",
      probe_core.build_model_access(e_missing_url, "m") is None)
check("④ env 缺失（空 dict）经 env_from_os → None",
      probe_core.build_model_access(probe_core.env_from_os({}), None) is None)
check("④ 非法 URL → null", probe_core.build_model_access(base_env(engine_url="not-a-url", engine_model="m")) is None)
check("④ 模型为空（无任何来源）→ null",
      probe_core.build_model_access(base_env(engine_id="")) is None)
e_ok = probe_core.env_from_os({"SM75_ENGINE_URL": "http://192.0.2.10:40001"})
check("④ SM75_ENGINE_URL 显式设置 → flag True", e_ok["engine_url_set"] is True)

# ---------- ⑤ hasKey 布尔＋帧/返回值不含 Key 值 ----------

k_on = probe_core.build_model_access(base_env(engine_model="m", engine_key=TEST_KEY))
k_off = probe_core.build_model_access(base_env(engine_model="m", engine_key=""))
check("⑤ hasKey=True（仅布尔）", k_on and k_on["hasKey"] is True, str(k_on and k_on.get("hasKey")))
check("⑤ hasKey=False", k_off and k_off["hasKey"] is False, str(k_off and k_off.get("hasKey")))
check("⑤ 返回值不含 Key 值", k_on is not None and TEST_KEY not in json.dumps(k_on, ensure_ascii=False))

# ---------- ⑥ SM75_PROBE_MODEL_ACCESS 开关（默认 1；0 → null） ----------

check("⑥ 默认开（env 未设）", probe_core.env_from_os({})["model_access"] is True)
check("⑥ =1 → 开", probe_core.env_from_os({"SM75_PROBE_MODEL_ACCESS": "1"})["model_access"] is True)
check("⑥ =0 → 关", probe_core.env_from_os({"SM75_PROBE_MODEL_ACCESS": "0"})["model_access"] is False)
e_off = probe_core.env_from_os({"SM75_ENGINE_URL": "http://192.0.2.10:40001",
                                "SM75_ENGINE_MODEL": "m", "SM75_PROBE_MODEL_ACCESS": "0"})
check("⑥ 开关关 → build_model_access=None", probe_core.build_model_access(e_off, "m") is None)

# ---------- ⑦ Probe.build_frame 集成：每帧带 model_access/updatedAt=ts/不泄 Key ----------

WORK = tempfile.mkdtemp(prefix="model-access-")


class DummyAdapter:
    def __init__(self, model="metrics-model"):
        self.model = model

    def new_state(self):
        return {}

    def collect(self, url, key, state):
        return {"model": self.model, "up": True, "capabilities": {"adapter": "dummy"}}


def make_probe_env(**over):
    e = {"SM75_ENGINE_RUNTIME": "sm75",
         "SM75_ENGINE_URL": "http://192.0.2.10:40001",
         "SM75_ENGINE_ID": "engine-row-id",
         "SM75_ENGINE_MODEL": "Qwen4-35B-A3B-FP8-opt-rebuild-v1-panel-v5-tp8-p2p-v1",
         "SM75_ENGINE_KEY": TEST_KEY,
         "SM75_PROBE_CMD_LOG": os.path.join(WORK, "cmdlog.jsonl"),
         "SM75_PROBE_P8_CMD_FILE": os.path.join(WORK, "cmd.json"),
         "SM75_PROBE_PSTATE_STATE_FILE": os.path.join(WORK, "state.json")}
    e.update(over)
    return probe_core.env_from_os(e)


with mock.patch.dict(sys.modules, {"pynvml": None}):
    probe = probe_core.Probe(make_probe_env(), DummyAdapter(), log=lambda *a: None)
    frame = probe.build_frame([], [])
ma = frame.get("model_access")
check("⑦ build_frame 带 model_access 且与契约一致",
      isinstance(ma, dict) and ma["provider"] == "gpustack-engine" and ma["name"] == "GPUStack 引擎"
      and ma["api"] == "openai-completions" and ma["source"] == "probe"
      and ma["baseUrl"] == "http://192.0.2.10:40001/v1"
      and ma["models"] == ["Qwen4-35B-A3B-FP8-opt-rebuild-v1-panel-v5-tp8-p2p-v1"]
      and ma["hasKey"] is True, str(ma))
check("⑦ updatedAt == 当前帧 ts（float）",
      ma and isinstance(frame["ts"], float) and ma["updatedAt"] == frame["ts"],
      f"ts={frame['ts']} updatedAt={ma and ma.get('updatedAt')}")
check("⑦ 整帧 JSON 不含 Key 值", TEST_KEY not in json.dumps(frame, ensure_ascii=False))
check("⑦ 原帧行为不变：engine.model 仍被 pop、model 顶层仍在",
      "model" not in frame["engine"] and "capabilities" not in frame["engine"]
      and frame["model"] == "metrics-model" and frame["schema"] == "sm75.probe.v1")

with mock.patch.dict(sys.modules, {"pynvml": None}):
    probe_off = probe_core.Probe(make_probe_env(SM75_PROBE_MODEL_ACCESS="0"), DummyAdapter(),
                                 log=lambda *a: None)
    frame_off = probe_off.build_frame([], [])
check("⑦ 开关=0：帧仍有 model_access 键且为 null",
      "model_access" in frame_off and frame_off["model_access"] is None, str(frame_off.get("model_access")))

with mock.patch.dict(sys.modules, {"pynvml": None}):
    probe_nomodel = probe_core.Probe(make_probe_env(SM75_ENGINE_MODEL="", SM75_ENGINE_ID="unknown"),
                                     DummyAdapter(model=None), log=lambda *a: None)
    frame_nm = probe_nomodel.build_frame([], [])
check("⑦ 全无模型：帧带 model_access=null（不抛、不造默认值）",
      "model_access" in frame_nm and frame_nm["model_access"] is None, str(frame_nm.get("model_access")))

with mock.patch.dict(sys.modules, {"pynvml": None}):
    probe_fb = probe_core.Probe(make_probe_env(SM75_ENGINE_MODEL=""), DummyAdapter(model="fm-1"),
                                log=lambda *a: None)
    frame_fb = probe_fb.build_frame([], [])
check("⑦ 集成回退：无 env 模型 → 用适配器 model",
      frame_fb["model_access"] and frame_fb["model_access"]["models"] == ["fm-1"],
      str(frame_fb.get("model_access")))

# ---------- ⑧ 跨机 advertise：覆盖 model_access.baseUrl（内部抓取仍 engine_url） ----------

e_adv = probe_core.env_from_os({
    "SM75_ENGINE_URL": "http://127.0.0.1:8000",
    "SM75_ENGINE_ADVERTISE_URL": "  http://10.0.0.5:8000  ",
    "SM75_ENGINE_ADVERTISE_HOST": " gpu.lan ",
    "SM75_ENGINE_MODEL": "m1",
})
check("⑧ env_from_os 读 advertise_url/host 并 trim",
      e_adv["advertise_url"] == "http://10.0.0.5:8000" and e_adv["advertise_host"] == "gpu.lan",
      str((e_adv.get("advertise_url"), e_adv.get("advertise_host"))))
check("⑧ advertise 不改内部 engine_url",
      e_adv["engine_url"] == "http://127.0.0.1:8000" and e_adv["engine_url_set"] is True,
      str(e_adv["engine_url"]))
acc_url = probe_core.build_model_access(
    probe_core.env_from_os({"SM75_ENGINE_URL": "http://127.0.0.1:8000",
                            "SM75_ENGINE_ADVERTISE_URL": "http://10.0.0.5:8000",
                            "SM75_ENGINE_MODEL": "m1"}))
check("⑧ ADVERTISE_URL 覆盖 baseUrl（禁 127 泄露）",
      acc_url and acc_url["baseUrl"] == "http://10.0.0.5:8000/v1" and "127.0.0.1" not in acc_url["baseUrl"],
      str(acc_url and acc_url.get("baseUrl")))
acc_url_v1 = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True,
    advertise_url="http://10.0.0.5:8000/v1/", advertise_host=""))
check("⑧ ADVERTISE_URL 归一化（/v1/ → /v1，不重复）",
      acc_url_v1 and acc_url_v1["baseUrl"] == "http://10.0.0.5:8000/v1",
      str(acc_url_v1 and acc_url_v1.get("baseUrl")))
acc_url_path = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True,
    advertise_url="https://gpu.example:8443/openai", advertise_host=""))
check("⑧ ADVERTISE_URL 保留前缀路径并补 /v1",
      acc_url_path and acc_url_path["baseUrl"] == "https://gpu.example:8443/openai/v1",
      str(acc_url_path and acc_url_path.get("baseUrl")))
acc_both = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True,
    advertise_url="http://10.0.0.5:8000", advertise_host="10.9.9.9"))
check("⑧ ADVERTISE_URL 优先于 ADVERTISE_HOST",
      acc_both and acc_both["baseUrl"] == "http://10.0.0.5:8000/v1",
      str(acc_both and acc_both.get("baseUrl")))
acc_host = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True, engine_url="http://127.0.0.1:9000",
    advertise_url="", advertise_host="10.0.0.5"))
check("⑧ ADVERTISE_HOST：host 沿用 engine_url 端口",
      acc_host and acc_host["baseUrl"] == "http://10.0.0.5:9000/v1",
      str(acc_host and acc_host.get("baseUrl")))
acc_host_port = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True, engine_url="http://127.0.0.1:9000",
    advertise_url="", advertise_host="10.0.0.5:9001"))
check("⑧ ADVERTISE_HOST：host:port 显式端口优先",
      acc_host_port and acc_host_port["baseUrl"] == "http://10.0.0.5:9001/v1",
      str(acc_host_port and acc_host_port.get("baseUrl")))
acc_host_https = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True, engine_url="https://internal.lan:8443",
    advertise_url="", advertise_host="gpu.example"))
check("⑧ ADVERTISE_HOST：https 沿用 engine_url scheme",
      acc_host_https and acc_host_https["baseUrl"] == "https://gpu.example:8443/v1",
      str(acc_host_https and acc_host_https.get("baseUrl")))
acc_host_noport = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True, engine_url="http://internal.lan",
    advertise_url="", advertise_host="10.0.0.5"))
check("⑧ ADVERTISE_HOST：engine_url 无端口 → 不补假端口",
      acc_host_noport and acc_host_noport["baseUrl"] == "http://10.0.0.5/v1",
      str(acc_host_noport and acc_host_noport.get("baseUrl")))
acc_host_v6 = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True, engine_url="http://127.0.0.1:8000",
    advertise_url="", advertise_host="[2001:db8::1]:8000"))
check("⑧ ADVERTISE_HOST：IPv6 [addr]:port 支持",
      acc_host_v6 and acc_host_v6["baseUrl"] == "http://[2001:db8::1]:8000/v1",
      str(acc_host_v6 and acc_host_v6.get("baseUrl")))

e_adv_only = probe_core.env_from_os({"SM75_ENGINE_ADVERTISE_URL": "http://10.0.0.5:8000",
                                     "SM75_ENGINE_MODEL": "m1"})
check("⑧ 仅 advertise_url（无 ENGINE_URL）→ engine_url_set=True",
      e_adv_only["engine_url_set"] is True)
acc_adv_only = probe_core.build_model_access(e_adv_only)
check("⑧ 仅 advertise_url → baseUrl 用 advertise（模型走 engine_model）",
      acc_adv_only and acc_adv_only["baseUrl"] == "http://10.0.0.5:8000/v1"
      and acc_adv_only["models"] == ["m1"], str(acc_adv_only))
e_ah_only = probe_core.env_from_os({"SM75_ENGINE_ADVERTISE_HOST": "10.0.0.5",
                                    "SM75_ENGINE_MODEL": "m1"})
check("⑧ 仅 advertise_host → engine_url_set=True 且默认 engine_url 不变",
      e_ah_only["engine_url_set"] is True
      and urllib.parse.urlsplit(e_ah_only["engine_url"]).port == 8000,
      str(e_ah_only.get("engine_url")))
acc_ah_only = probe_core.build_model_access(e_ah_only)
check("⑧ 仅 advertise_host（无 ENGINE_URL）→ 用默认 engine_url 端口 8000",
      acc_ah_only and acc_ah_only["baseUrl"] == "http://10.0.0.5:8000/v1",
      str(acc_ah_only and acc_ah_only.get("baseUrl")))

e_plain = probe_core.env_from_os({"SM75_ENGINE_URL": "http://192.0.2.10:40001",
                                  "SM75_ENGINE_MODEL": "m1"})
acc_plain = probe_core.build_model_access(e_plain)
check("⑧ 无 advertise → 旧行为（baseUrl=engine_url）不回归",
      acc_plain and acc_plain["baseUrl"] == "http://192.0.2.10:40001/v1"
      and e_plain["advertise_url"] == "" and e_plain["advertise_host"] == "",
      str(acc_plain and acc_plain.get("baseUrl")))
acc_ws = probe_core.build_model_access(probe_core.env_from_os({
    "SM75_ENGINE_URL": "http://127.0.0.1:8000", "SM75_ENGINE_MODEL": "m1",
    "SM75_ENGINE_ADVERTISE_URL": "   "}))
check("⑧ 空白 ADVERTISE_URL 视为未设 → 回退 engine_url",
      acc_ws and acc_ws["baseUrl"] == "http://127.0.0.1:8000/v1", str(acc_ws))
check("⑧ 非法 ADVERTISE_URL → None（不回退内部 127 地址）",
      all(probe_core.build_model_access(probe_core.env_from_os({
          "SM75_ENGINE_URL": "http://127.0.0.1:8000", "SM75_ENGINE_MODEL": "m1",
          "SM75_ENGINE_ADVERTISE_URL": bad})) is None
          for bad in ("not-a-url", "ftp://gpu:8000", "http://gpu:abc")))
check("⑧ 非法 ADVERTISE_HOST → None",
      all(probe_core.build_model_access(base_env(
          engine_model="m1", engine_url_set=True, advertise_url="", advertise_host=bad)) is None
          for bad in ("http://10.0.0.5:8000", "10.0.0.5:abc", "host/path", "a b",
                      "::1", "[bad]:8000", ":8000", "10.0.0.5:")))
acc_inv_prio = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True, engine_url="http://127.0.0.1:8000",
    advertise_url="not-a-url", advertise_host="10.0.0.5"))
check("⑧ ADVERTISE_URL 非法时不回退 HOST/engine_url → None", acc_inv_prio is None, str(acc_inv_prio))
acc_k = probe_core.build_model_access(base_env(
    engine_model="m1", engine_url_set=True, engine_key=TEST_KEY,
    advertise_url="http://10.0.0.5:8000", advertise_host=""))
check("⑧ advertise 下 hasKey 仍布尔且不泄 Key",
      acc_k and acc_k["hasKey"] is True and TEST_KEY not in json.dumps(acc_k, ensure_ascii=False))


class RecordingAdapter(DummyAdapter):
    def __init__(self, model="metrics-model"):
        super().__init__(model)
        self.calls = []

    def collect(self, url, key, state):
        self.calls.append(url)
        return super().collect(url, key, state)


with mock.patch.dict(sys.modules, {"pynvml": None}):
    rec = RecordingAdapter()
    probe_adv = probe_core.Probe(make_probe_env(
        SM75_ENGINE_URL="http://127.0.0.1:8000",
        SM75_ENGINE_ADVERTISE_URL="http://10.0.0.5:8000"), rec, log=lambda *a: None)
    frame_adv = probe_adv.build_frame([], [])
ma_adv = frame_adv.get("model_access")
check("⑧ build_frame：baseUrl=advertise 且抓取仍用内部 engine_url",
      rec.calls == ["http://127.0.0.1:8000"] and ma_adv and ma_adv["baseUrl"] == "http://10.0.0.5:8000/v1",
      str((rec.calls, ma_adv and ma_adv.get("baseUrl"))))
check("⑧ 帧 probe.version=1.1.0 且 PROBE_VERSION=1.1.0",
      probe_core.PROBE_VERSION == "1.1.0" and frame_adv["probe"]["version"] == "1.1.0",
      str(frame_adv.get("probe")))
with mock.patch.dict(sys.modules, {"pynvml": None}):
    rec_h = RecordingAdapter()
    probe_ah = probe_core.Probe(make_probe_env(
        SM75_ENGINE_URL="http://127.0.0.1:8000",
        SM75_ENGINE_ADVERTISE_HOST="10.0.0.5"), rec_h, log=lambda *a: None)
    frame_ah = probe_ah.build_frame([], [])
check("⑧ build_frame（HOST 覆盖）：baseUrl=http://10.0.0.5:8000/v1，抓取仍 127",
      rec_h.calls == ["http://127.0.0.1:8000"]
      and frame_ah["model_access"] and frame_ah["model_access"]["baseUrl"] == "http://10.0.0.5:8000/v1",
      str((rec_h.calls, frame_ah.get("model_access"))))
check("⑧ 帧 model_access 无 127.0.0.1 泄露（设置 advertise 时）",
      "127.0.0.1" not in json.dumps(frame_ah["model_access"], ensure_ascii=False))

print(f"\n== model_access 汇总: {len(PASS)} PASS / {len(FAIL)} FAIL ==")
if FAIL:
    print("失败项:", FAIL)
sys.exit(1 if FAIL else 0)
