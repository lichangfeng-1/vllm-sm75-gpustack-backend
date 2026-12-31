"""sm75-engine-probe core：NVML 采样＋统一帧构造＋POST 上报＋命令白名单处理＋守护循环。

协议：schema sm75.probe.v1
零依赖：python3 stdlib；pynvml 可选（缺失时 gpus=[] 不崩）。
r6：帧新增顶层 host 对象（引擎主机 CPU/内存/负载/uptime/温度；
纯 stdlib 读 /proc 与 /sys 文本，缺失/无权限逐项宽容 null 不抛；加可选键不升协议版本）。
r6b：host 顶层追加 hostname／net_rx_kib_s／net_tx_kib_s
（/proc/net/dev 跨 tick 双采样，排除 lo）／disk[]（/proc/mounts＋statvfs，去重排除虚拟/网络 fs，≤8）；
字段对齐面板 console/probe-summary.mjs normalizeHost 白名单（17 键）。
"""
import glob
import ipaddress
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PROBE_VERSION = "1.1.0"
SCHEMA = "sm75.probe.v1"

# ---------- r3 工具：行 GPU 过滤＋非回环 engine_url 派生（2026-12-28） ----------

LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1", "0.0.0.0")


def parse_row_gpus(raw):
    """PSTATE_GPUS（如 "4,5,6,7"）→ set[int]；缺失/无合法项 → None。

    r4：不再用于过滤 gpus（用户否 r3 过滤口径），仅作 frame.gpu_ids
    的本行归属标记源；None → gpu_ids=null。
    """
    if not isinstance(raw, str) or not raw.strip():
        return None
    ids = set()
    for tok in raw.split(","):
        tok = tok.strip()
        if tok.isdigit():
            ids.add(int(tok))
    return ids or None


def filter_gpus(rows, row_gpus):
    """按行 GPU 集合过滤 NVML 采样行（index 交集）；row_gpus=None → 原样返回。"""
    if row_gpus is None:
        return list(rows)
    return [g for g in rows if isinstance(g.get("index"), int) and g["index"] in row_gpus]


def primary_worker_ip():
    """本机主 IP（UDP connect 技巧，不发实际报文；--network none/无路由 → None）。"""
    import socket
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("10.255.255.255", 1))
        return sock.getsockname()[0]
    except OSError:
        return None
    finally:
        try:
            sock.close()
        except OSError:
            pass


def panel_url_host(raw_panel_url):
    """SM75_PANEL_URL → host（解析失败 → None）。"""
    if not isinstance(raw_panel_url, str) or not raw_panel_url.strip():
        return None
    try:
        return urllib.parse.urlsplit(raw_panel_url.strip()).hostname
    except ValueError:
        return None


def derive_engine_url(raw_engine_url, panel_url, engine_port, worker_ip=None):
    """/metrics 与 model_access 用地址：显式 SM75_ENGINE_URL（含回环，本地/共享 netns 合法）原样优先；
    缺省/非法 → 按 SM75_PANEL_URL host → 本机 worker IP 派生（端口取 SM75_ENGINE_PORT，默认 8000），
    不再盲落 127.0.0.1:8000；全不可得才回环兜底（无面板/无网络的本地 dry-run）。"""
    port = None
    if isinstance(engine_port, str) and engine_port.strip().isdigit():
        port = engine_port.strip()
    scheme, host, raw_port, path = "http", None, None, ""
    explicit_valid = False
    if isinstance(raw_engine_url, str) and raw_engine_url.strip():
        try:
            parts = urllib.parse.urlsplit(raw_engine_url.strip())
            if parts.scheme in ("http", "https") and parts.hostname:
                scheme, host, raw_port, path = parts.scheme, parts.hostname, parts.port, parts.path
                explicit_valid = True
        except ValueError:
            pass
    if explicit_valid:
        return raw_engine_url.strip().rstrip("/")  # 显式设置原样（旧行为保留，含 127）
    if port is None:
        port = "8000"
    cand = panel_url_host(panel_url) or (worker_ip if isinstance(worker_ip, str) and worker_ip else None)
    if cand:
        return "%s://%s:%s" % (scheme, cand, port)
    return "http://127.0.0.1:%s" % port

# ---------- Prometheus 文本解析（适配器共用） ----------

def parse_prometheus(text):
    """返回 {family: {"samples": [(labels_dict, value)], "buckets": {(le): value合计}, "sum":, "count":}}"""
    fams = {}
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.rsplit(" ", 1)
        if len(parts) != 2:
            continue
        ident, raw = parts
        try:
            val = float(raw)
        except ValueError:
            continue
        base_name, labels = _split_ident(ident)
        if base_name.endswith("_bucket"):
            base = base_name[: -len("_bucket")]
            le = labels.get("le", "")
            f = fams.setdefault(base, _new_fam())
            f["buckets"][le] = f["buckets"].get(le, 0.0) + val
        else:
            f = fams.setdefault(base_name, _new_fam())
            f["samples"].append((labels, val))
    return fams


def _new_fam():
    return {"samples": [], "buckets": {}, "sum": None, "count": None}


def _split_ident(ident):
    if "{" in ident:
        name, rest = ident.split("{", 1)
        labels = {}
        for chunk in _label_chunks(rest.rstrip("}")):
            if "=" in chunk:
                k, v = chunk.split("=", 1)
                labels[k] = v.strip('"')
        return name, labels
    return ident, {}


def _label_chunks(s):
    out, cur, inq = [], "", False
    for ch in s:
        if ch == '"':
            inq = not inq
            cur += ch
        elif ch == "," and not inq:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    if cur:
        out.append(cur)
    return out


def sum_family(fams, name):
    """同名族多 label 序列求和（counter/gauge 通用）；无则 None。"""
    f = fams.get(name)
    if not f or not f["samples"]:
        return None
    return sum(v for _, v in f["samples"])


def hist_snapshot(fams, name):
    """直方图当前累计快照 → {buckets:{le:cum}, sum, count}（Prometheus 累计口径，面板侧可做差分）。"""
    f = fams.get(name)
    if not f or (not f["buckets"] and not f["samples"]):
        return None
    return {"buckets": dict(f["buckets"]),
            "sum": sum_family(fams, name + "_sum"),
            "count": sum_family(fams, name + "_count")}


# ---------- NVML 采样（passive，复用 hardware.py 同款字段） ----------

def bdf_of(pci):
    """pci.busId → 规范 BDF 串（A4 每卡全字段含 bdf；bytes/str/int 三种返回形态都兜住）。"""
    if pci is None:
        return None
    raw = getattr(pci, "busId", None)
    if raw is None:
        raw = getattr(pci, "bus_id", None)
    if raw is None:
        return None
    if isinstance(raw, bytes):
        raw = raw.decode("ascii", "replace")
    if isinstance(raw, int):
        return "0x%x" % raw
    raw = str(raw).strip()
    return raw.upper() or None


class NvmlSampler:
    def __init__(self, log=print, row_gpus=None):
        self.log = log
        self.n = None
        self.available = False
        # r4：不过滤——gpus＝容器 NVML 可见全部卡；row_gpus 仅作本行标记源
        # （frame.gpu_ids）；gpus_scope 固定 "container"（容器视角全卡，行归属看 gpu_ids）
        self.row_gpus = row_gpus
        self.scope = "container"
        self._last_pstate = {}
        try:
            import pynvml as n
            n.nvmlInit()
            self.n = n
            self.available = True
        except Exception as exc:
            log(f"[probe] NVML 不可用（gpus 置空，不影响上报）: {type(exc).__name__}: {exc}")

    def sample(self):
        n = self.n
        if not self.available:
            return [], []
        try:
            handles = [n.nvmlDeviceGetHandleByIndex(i) for i in range(n.nvmlDeviceGetCount())]
        except Exception as exc:
            self.log(f"[probe] NVML 枚举失败: {exc}")
            return [], []
        rows, events = [], []

        def value(fn, *args):
            try:
                v = fn(*args)
                return v.decode() if isinstance(v, bytes) else v
            except n.NVMLError:
                return None
        for i, h in enumerate(handles):
            mem = value(n.nvmlDeviceGetMemoryInfo, h)
            util = value(n.nvmlDeviceGetUtilizationRates, h)
            pci = value(n.nvmlDeviceGetPciInfo, h)
            power = value(n.nvmlDeviceGetPowerUsage, h)
            state = value(n.nvmlDeviceGetPerformanceState, h)
            pstate = f"P{state}" if state is not None else None
            prev = self._last_pstate.get(i)
            if prev is not None and pstate is not None and prev != pstate:
                events.append({"type": "pstate_change", "gpu": i, "from": prev,
                               "to": pstate, "ts": time.time()})
            if pstate is not None:
                self._last_pstate[i] = pstate
            rows.append({
                "index": i,
                "uuid": value(n.nvmlDeviceGetUUID, h),
                "name": value(n.nvmlDeviceGetName, h),
                "bdf": bdf_of(pci),
                "util": util.gpu if util else None,
                "mem_used_mib": mem.used / 2**20 if mem else None,
                "mem_total_mib": mem.total / 2**20 if mem else None,
                "temp": value(n.nvmlDeviceGetTemperature, h, n.NVML_TEMPERATURE_GPU),
                "power_w": power / 1000 if power is not None else None,
                "pstate": pstate,
                "core_mhz": value(n.nvmlDeviceGetClockInfo, h, n.NVML_CLOCK_GRAPHICS),
                "mem_mhz": value(n.nvmlDeviceGetClockInfo, h, n.NVML_CLOCK_MEM),
                "pcie_gen": value(n.nvmlDeviceGetCurrPcieLinkGeneration, h),
                "pcie_max_gen": value(n.nvmlDeviceGetMaxPcieLinkGeneration, h),
                "pcie_width": value(n.nvmlDeviceGetCurrPcieLinkWidth, h),
                "pcie_max_width": value(n.nvmlDeviceGetMaxPcieLinkWidth, h),
                "pcie_rx_kbps": value(n.nvmlDeviceGetPcieThroughput, h, n.NVML_PCIE_UTIL_RX_BYTES),
                "pcie_tx_kbps": value(n.nvmlDeviceGetPcieThroughput, h, n.NVML_PCIE_UTIL_TX_BYTES),
            })
        # r4：撤除 r3 的 PSTATE_GPUS 交集过滤（rows/events 全量上报；容器读到几卡显示几卡）
        return rows, events


# ---------- P2P 能力矩阵＋拓扑（静态能力，启动采一次缓存；形同 console/hardware.py --p2p） ----------

def _p2p_caps_index(n, attr):
    """pynvml 常量兼容：部分版本为 tuple（如 (0,)），取首元素；缺失→None。"""
    raw = getattr(n, attr, None)
    if isinstance(raw, tuple):
        return raw[0] if raw else None
    return raw


def collect_p2p(nvml, log=print):
    """NVML 驱动级 P2P 能力矩阵：所有 i≠j 的 read/write 状态码（0=OK；拿不到→None）。

    形同 console/hardware.py --p2p：nvmlDeviceGetP2PStatus(handle_i, handle_j, caps)。
    """
    n = getattr(nvml, "n", None)
    if n is None or not getattr(nvml, "available", False):
        return []
    try:
        handles = [n.nvmlDeviceGetHandleByIndex(i) for i in range(n.nvmlDeviceGetCount())]
    except Exception as exc:
        log(f"[probe] P2P 枚举失败（p2p 置空）: {type(exc).__name__}: {exc}")
        return []
    read_cap = _p2p_caps_index(n, "NVML_P2P_CAPS_INDEX_READ")
    write_cap = _p2p_caps_index(n, "NVML_P2P_CAPS_INDEX_WRITE")

    def status(a, b, cap):
        if cap is None:
            return None
        try:
            v = n.nvmlDeviceGetP2PStatus(a, b, cap)
            return v.decode() if isinstance(v, bytes) else v
        except Exception:
            return None

    return [{"source": i, "target": j,
             "read": status(a, b, read_cap), "write": status(a, b, write_cap)}
            for i, a in enumerate(handles) for j, b in enumerate(handles) if i != j]


def collect_topology():
    """nvidia-smi topo -m / -p2p r/w/p → {matrix, read, write, pcie}（同 hardware.py 形状；缺命令/超时带 error 不抛）。"""
    out = {}
    for name, flags in [("matrix", ["-m"]), ("read", ["-p2p", "r"]),
                        ("write", ["-p2p", "w"]), ("pcie", ["-p2p", "p"])]:
        cmd = ["nvidia-smi", "topo", *flags]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True,
                                  encoding="utf-8", errors="replace", timeout=3)
            out[name] = {"command": " ".join(cmd), "output": proc.stdout,
                         "error": proc.stderr, "exitCode": proc.returncode}
        except Exception as exc:
            out[name] = {"command": " ".join(cmd), "error": str(exc)}
    return out


# ---------- 命令处理（白名单校验＋实接容器内 pstate-supervisor 命令文件） ----------

CMD_WHITELIST = ("p8", "active", "set_idle_timeout")


class CommandHandler:
    """实接模式：原子写命令文件（与 pstate-supervisor.sh 的 $PSTATE_CMD_FILE 对接）。

    stub=True 时保留旧桩行为（写 CMD_LOG JSONL），env SM75_PROBE_P8_STUB=1 回退。
    """

    def __init__(self, log_path, cmd_file=None, stub=False):
        self.log_path = log_path
        self.cmd_file = cmd_file
        self.stub = stub or cmd_file is None

    def execute(self, cmd):
        cid = cmd.get("id")
        op = cmd.get("op")
        args = cmd.get("args") or {}
        if op not in CMD_WHITELIST:
            return {"id": cid, "ok": False, "error": f"unknown op: {op}"}
        seconds = None
        if op == "set_idle_timeout":
            seconds = args.get("seconds")
            if (isinstance(seconds, bool) or not isinstance(seconds, (int, float))
                    or not float(seconds).is_integer() or not 30 <= seconds <= 86400):
                return {"id": cid, "ok": False, "error": "invalid_seconds"}
            seconds = int(seconds)
        if self.stub:
            try:
                with open(self.log_path, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"ts": time.time(), "id": cid, "op": op, "args": args},
                                       ensure_ascii=False) + "\n")
            except OSError as exc:
                return {"id": cid, "ok": False, "error": f"cmd log write failed: {exc}"}
            return {"id": cid, "ok": True, "result": {"accepted_stub": True, "op": op}}
        action = "config" if op == "set_idle_timeout" else op
        payload = {"action": action, "id": cid, "ts": time.time()}
        if action == "config":
            payload["idle_timeout_s"] = seconds
        try:
            self._atomic_write(self.cmd_file, json.dumps(payload, ensure_ascii=False) + "\n")
        except OSError as exc:
            return {"id": cid, "ok": False, "error": f"cmd file write failed: {exc}"}
        result = {"written": action}
        if action == "config":
            result["idle_timeout_s"] = seconds
        return {"id": cid, "ok": True, "result": result}

    @staticmethod
    def _atomic_write(path, text):
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)


# ---------- 滚动窗口（rate 计算用，保留最近 window_s 秒的累计值快照） ----------

class RollingWindow:
    def __init__(self, window_s=60.0, maxlen=200):
        self.window_s = window_s
        self.maxlen = maxlen
        self.snaps = []  # (ts, {name: total})

    def add(self, ts, totals):
        self.snaps.append((ts, totals))
        cutoff = ts - self.window_s
        while len(self.snaps) > 1 and self.snaps[1][0] < cutoff or len(self.snaps) > self.maxlen:
            self.snaps.pop(0)

    def delta(self, name):
        """窗口首末累计值差 → (delta, dt)；样本不足或无该键返回 (None, None)。"""
        if len(self.snaps) < 2:
            return None, None
        (t0, s0), (t1, s1) = self.snaps[0], self.snaps[-1]
        if name not in s0 or name not in s1:
            return None, None
        dt = t1 - t0
        if dt <= 0:
            return None, None
        return s1[name] - s0[name], dt


# ---------- 模型接入默认参数（帧顶层 model_access；不含 Key 值） ----------

MODEL_ACCESS_PROVIDER = "gpustack-engine"
MODEL_ACCESS_NAME = "GPUStack 引擎"
MODEL_ACCESS_API = "openai-completions"
MODEL_ACCESS_SOURCE = "probe"


def normalize_model_base_url(raw):
    """SM75_ENGINE_URL → OpenAI 兼容 baseUrl：去尾部 /；路径不以 /v1 结尾则补 /v1。

    仅接受 http/https 且 host 合法；非法/缺失 → None。
    """
    if not isinstance(raw, str) or not raw.strip():
        return None
    raw = raw.strip()
    try:
        parts = urllib.parse.urlsplit(raw)
        host = parts.hostname
        _ = parts.port  # 端口非法（如 :abc）时抛 ValueError
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    path = parts.path.rstrip("/")
    if not path.endswith("/v1"):
        path += "/v1"
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, path, "", ""))


def _advertise_host_base_url(raw_host, engine_url):
    """SM75_ENGINE_ADVERTISE_HOST（host 或 host:port）→ 归一化 baseUrl；非法 → None。

    未带端口时沿用 engine_url 的端口；scheme 沿用 engine_url（合法 http/https）否则 http。
    """
    if not isinstance(raw_host, str):
        return None
    host = raw_host.strip()
    if not host or any(ch in host for ch in "/?#@ \t\r\n"):
        return None
    scheme, engine_port = "http", None
    if isinstance(engine_url, str) and engine_url.strip():
        try:
            ep = urllib.parse.urlsplit(engine_url.strip())
            if ep.scheme in ("http", "https") and ep.hostname:
                scheme = ep.scheme
                engine_port = ep.port
        except ValueError:
            pass
    if host.startswith("["):
        end = host.find("]")
        if end == -1:
            return None
        inner, rest = host[1:end], host[end + 1:]
        try:
            ipaddress.IPv6Address(inner)
        except ValueError:
            return None
        if rest and not (rest.startswith(":") and rest[1:].isdigit()):
            return None
        netloc = host
        has_port = bool(rest)
    else:
        if host.count(":") > 1:
            return None
        has_port = ":" in host
        if has_port:
            name, port = host.rsplit(":", 1)
            if not name or not port.isdigit():
                return None
        netloc = host
    if not has_port and engine_port:
        netloc = "%s:%s" % (netloc, engine_port)
    return normalize_model_base_url("%s://%s" % (scheme, netloc))


def _fallback_models(env, frame_model):
    """模型回退链：SM75_ENGINE_MODEL → 适配器 /metrics 模型名 → SM75_ENGINE_ID。

    过滤空串/占位符 "unknown"，去重保序；回退语义＝只取首个非空项（保留 list 形态）。
    """
    engine_id = env.get("engine_id")
    if engine_id == "unknown":  # env_from_os 的占位默认，不算模型
        engine_id = None
    seen, models = set(), []
    for cand in (env.get("engine_model"), frame_model, engine_id):
        if not isinstance(cand, str):
            continue
        val = cand.strip()
        if not val or val in seen:
            continue
        seen.add(val)
        models.append(val)
    return models[:1] or None


def build_model_access(env, frame_model=None, ts=None):
    """构造帧顶层 model_access（契约：帧顶层字段；跨机 advertise）。

    - 只上报默认接入参数（provider/name/api/baseUrl/models/hasKey/source/updatedAt）；
    - hasKey 仅布尔，绝不把 Key 值/凭据放入帧；
    - baseUrl 优先级：SM75_ENGINE_ADVERTISE_URL > SM75_ENGINE_ADVERTISE_HOST（沿用
      SM75_ENGINE_URL 的 scheme/port）> SM75_ENGINE_URL；显式 advertise 非法 → None（不回退，
      避免把内部 127 地址当对外地址）；advertise 只影响 baseUrl，内部抓取仍用 engine_url；
    - env 缺失/非法、模型为空或 SM75_PROBE_MODEL_ACCESS=0 → None（不抛异常、不造默认值）。
    """
    if not env.get("model_access", True):
        return None
    if env.get("engine_url_set") is False:  # 显式未设置 SM75_ENGINE_URL 且无 advertise
        return None
    adv_url = env.get("advertise_url") or ""
    adv_host = env.get("advertise_host") or ""
    if adv_url:
        base_url = normalize_model_base_url(adv_url)
    elif adv_host:
        base_url = _advertise_host_base_url(adv_host, env.get("engine_url"))
    else:
        base_url = normalize_model_base_url(env.get("engine_url"))
    if not base_url:
        return None
    models = _fallback_models(env, frame_model)
    if not models:
        return None
    return {
        "provider": MODEL_ACCESS_PROVIDER,
        "name": MODEL_ACCESS_NAME,
        "api": MODEL_ACCESS_API,
        "baseUrl": base_url,
        "models": models,
        "hasKey": bool(env.get("engine_key")),
        "source": MODEL_ACCESS_SOURCE,
        "updatedAt": float(ts if ts is not None else time.time()),
    }


# ---------- r5：interval 钳制＋引擎启动参数白名单上报 ----------

INTERVAL_MIN_S, INTERVAL_MAX_S, INTERVAL_DEFAULT_S = 0.5, 4.0, 2.0


def _stderr_log(*a):
    print(*a, file=sys.stderr)


def clamp_interval_s(raw, log=None):
    """SM75_PROBE_INTERVAL_S → 钳制到 [0.5,4] 秒（r5 定 [1,4]；r6c 下限 1.0→0.5）。

    float/int 字符串均接受；缺失/空/非法/NaN → 默认 2；越界 → 钳到边界并写一行
    "[sm75-probe] interval clamped ..."（非法值写 "interval invalid ..."）。返回 float。
    """
    _log = log or _stderr_log
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return INTERVAL_DEFAULT_S
    try:
        val = float(raw)
    except (TypeError, ValueError):
        _log(f"[sm75-probe] interval invalid {raw!r} -> default {INTERVAL_DEFAULT_S:g}s")
        return INTERVAL_DEFAULT_S
    if val != val:  # NaN
        _log(f"[sm75-probe] interval NaN -> default {INTERVAL_DEFAULT_S:g}s")
        return INTERVAL_DEFAULT_S
    cl = max(INTERVAL_MIN_S, min(INTERVAL_MAX_S, val))
    if cl != val:
        _log(f"[sm75-probe] interval clamped {val:g} -> {cl:g} (range [{INTERVAL_MIN_S:g},{INTERVAL_MAX_S:g}])")
    return cl


# 启动参数白名单：flag → engine.startup 键（别名归一到相同键）
STARTUP_FLAG_KEYS = {
    "--arch": "arch",
    "--quant": "quant",
    "--kv-cache-dtype": "kv_cache_dtype",
    "--tp": "tp",
    "--tensor-parallel-size": "tp",
    "--ep": "ep",
    "--expert-parallel-size": "ep",
    "--dcp": "dcp",
    "--decode-context-parallel-size": "dcp",
    "--dp": "dp",
    "--data-parallel-size": "dp",
    "--max-model-len": "max_model_len",
    "--max-num-seqs": "max_num_seqs",
    "--spec-method": "spec_method",
    "--draft-model": "draft_model_basename",
    "--served-model-name": "served_model_name",
    "--gpu-memory-utilization": "gpu_memory_utilization",
    "--prefill-chunk-12k": "prefill_chunk_12k",
    "--model": "model_path_basename",
}
STARTUP_KEYS = ("model_path_basename", "served_model_name", "arch", "quant", "kv_cache_dtype",
                "tp", "ep", "dcp", "dp", "max_model_len", "max_num_seqs", "spec_method",
                "draft_model_basename", "gpu_memory_utilization", "prefill_chunk_12k")
STARTUP_INT_KEYS = ("tp", "ep", "dcp", "dp", "max_model_len", "max_num_seqs")
STARTUP_BASENAME_KEYS = ("model_path_basename", "draft_model_basename")
SECRET_FLAGS = ("--api-key",)  # 凭据类参数绝不入帧；检出仅在 args 追加 "<redacted>" 占位
_STARTUP_FLAG_RE = re.compile(r"^--[a-z0-9][a-z0-9-]*(=.*)?$")
_NUMERIC_DASH_RE = re.compile(r"^-\d+(\.\d+)?$")


def _startup_as_int(val):
    if isinstance(val, str) and re.fullmatch(r"-?\d+", val.strip()):
        return int(val.strip())
    return val


def parse_startup_argv(tokens):
    """argv tokens → engine.startup 白名单结构（r5）。

    - 支持 ``--k=v`` 与 ``--k v`` 两种写法；``--max-model-len -1`` 的负数按值消费；
    - 别名归一（``--tensor-parallel-size``/``--tp`` → 同键，后出现者覆盖）；
    - 纯开关（白名单内无值，如 ``--prefill-chunk-12k``）→ True；缺失键 → None；
    - ``--model``/``--draft-model`` 只报 basename（不落宿主完整路径）；
    - ``--api-key``（任意写法）值丢弃，args 追加 ``--api-key=<redacted>``；
    - 空输入或白名单零命中 → None（不虚构结构，避免 PID1 非引擎时假阳性）。
    """
    if not tokens:
        return None
    out = {k: None for k in STARTUP_KEYS}
    args, redacted = [], False
    n = len(tokens)
    i = 0
    while i < n:
        t = str(tokens[i])
        if not _STARTUP_FLAG_RE.match(t):
            i += 1
            continue
        flag, sep, inline = t.partition("=")
        consumed = 1
        val = inline if sep else None
        if not sep and i + 1 < n:
            nxt = str(tokens[i + 1])
            if not nxt.startswith("-") or _NUMERIC_DASH_RE.match(nxt):
                val = nxt
                consumed = 2
        if flag in SECRET_FLAGS:
            redacted = True
            i += consumed
            continue
        key = STARTUP_FLAG_KEYS.get(flag)
        if key is None:
            i += 1  # 非白名单 flag 只跳自身，不误吃后续值 token
            continue
        v = True if val is None else val
        if key in STARTUP_BASENAME_KEYS and isinstance(v, str):
            out[key] = os.path.basename(v.rstrip("/")) or None
        elif key in STARTUP_INT_KEYS:
            out[key] = _startup_as_int(v)
        else:
            out[key] = v
        args.append(flag if v is True else "%s=%s" % (flag, v))
        i += consumed
    if redacted:
        args.append("--api-key=<redacted>")
    if not args:
        return None
    return dict(out, args=args)


def engine_argv_from_pid(pid=1):
    """/proc/<pid>/cmdline → argv tokens（非 Linux/无权限/空 → None）。"""
    try:
        with open("/proc/%d/cmdline" % pid, "rb") as f:
            raw = f.read()
    except OSError:
        return None
    toks = [t.decode("utf-8", "replace") for t in raw.split(b"\x00") if t]
    return toks or None


def collect_startup_tokens(environ=None, pid=1):
    """启动参数双源（r5）：以实际 exec 链为准，entrypoint→rt-pstate-entrypoint.sh→exec
    sm75-rt 后 PID1＝sm75-rt，优先 /proc/<pid>/cmdline（需含白名单 flag 才认定引擎 argv，
    source="proc1"）；未就绪/不像引擎 → env SM75_ENGINE_STARTUP_ARGS（entrypoint 翻译后回写，
    shlex 解析，source="env"）。两者皆不可得 → (None, None)。"""
    e = environ if environ is not None else os.environ
    toks = engine_argv_from_pid(pid)
    if toks and any(_STARTUP_FLAG_RE.match(str(t)) and str(t).partition("=")[0] in STARTUP_FLAG_KEYS
                    for t in toks):
        return toks, "proc1"
    raw = (e.get("SM75_ENGINE_STARTUP_ARGS") or "").strip()
    if raw:
        try:
            return shlex.split(raw), "env"
        except ValueError:
            return None, None
    return None, None


# ---------- r6：引擎主机 CPU/内存/负载/uptime/温度采集 ----------

HOST_KEYS = ("cpu_model", "hostname", "cpu_freq_mhz", "cpu_usage_pct", "load1", "load5", "load15",
             "mem_total_kib", "mem_used_kib", "mem_available_kib",
             "swap_total_kib", "swap_used_kib", "uptime_s", "cpu_temp_c",
             "net_rx_kib_s", "net_tx_kib_s", "disk")


def read_text(path):
    """读小文本文件；缺失/无权限/目录 → None（宽容不抛，探针不崩）。"""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return None


def parse_proc_stat_cpu(text):
    """/proc/stat 首行 "cpu " → (busy_ticks, total_ticks)；无效/缺失 → None。

    busy = total − idle − iowait（与 top 口径一致；guest 列现代内核已计入 user，不重复扣除）。
    """
    if not isinstance(text, str):
        return None
    for line in text.splitlines():
        if line.startswith("cpu "):
            toks = line.split()[1:]
            try:
                vals = [int(x) for x in toks]
            except ValueError:
                return None
            if len(vals) < 4:
                return None
            idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
            total = sum(vals)
            return (total - idle, total)
    return None


def cpu_usage_pct_from(prev, cur):
    """两组 (busy,total) 快照差 → 使用率 %（一位小数，钳 [0,100]）；任一缺失/Δtotal<=0 → None。"""
    if not prev or not cur:
        return None
    dt = cur[1] - prev[1]
    if dt <= 0:
        return None
    pct = (cur[0] - prev[0]) * 100.0 / dt
    return round(max(0.0, min(100.0, pct)), 1)


def parse_cpuinfo_model(text):
    """首个 "model name" 行 → 型号串；无（如 ARM）→ None。"""
    if not isinstance(text, str):
        return None
    for line in text.splitlines():
        if line.startswith("model name"):
            val = line.partition(":")[2].strip()
            return val or None
    return None


def parse_cpuinfo_freq_mhz(text):
    """"cpu MHz" 行全核均值（一位小数）；无行 → None。"""
    if not isinstance(text, str):
        return None
    vals = []
    for line in text.splitlines():
        if line.startswith("cpu MHz"):
            try:
                vals.append(float(line.partition(":")[2].strip()))
            except ValueError:
                continue
    if not vals:
        return None
    return round(sum(vals) / len(vals), 1)


def parse_loadavg(text):
    """/proc/loadavg 前三值 → dict(load1,load5,load15)；逐项非法 → 该项 None。"""
    out = {"load1": None, "load5": None, "load15": None}
    if not isinstance(text, str):
        return out
    for key, val in zip(("load1", "load5", "load15"), text.split()[:3]):
        try:
            out[key] = float(val)
        except ValueError:
            pass
    return out


def parse_meminfo(text):
    """/proc/meminfo → dict(mem_total_kib, mem_available_kib, swap_total_kib, swap_free_kib)；缺键 None。"""
    want = {"MemTotal": "mem_total_kib", "MemAvailable": "mem_available_kib",
            "SwapTotal": "swap_total_kib", "SwapFree": "swap_free_kib"}
    out = {v: None for v in want.values()}
    if not isinstance(text, str):
        return out
    for line in text.splitlines():
        key, sep, rest = line.partition(":")
        field = want.get(key.strip()) if sep else None
        if field is None:
            continue
        toks = rest.split()
        if toks and toks[0].isdigit():
            out[field] = int(toks[0])
    return out


def parse_uptime_s(text):
    """/proc/uptime 首值（秒，一位小数）；无效 → None。"""
    if not isinstance(text, str):
        return None
    toks = text.split()
    try:
        return round(float(toks[0]), 1)
    except (IndexError, ValueError):
        return None


def collect_cpu_temp_c(sys_root="/sys"):
    """温度（可选）：thermal_zone*/temp 优先，否则 hwmon/*/temp*_input；毫一度→℃ 钳 [0,200] 取最大。

    容器内 /sys 该路径常未挂 → None 属常态；异常值（如 -40 哨兵、>200℃）剔除。
    """
    vals = []
    for pat in ("class/thermal/thermal_zone*/temp", "class/hwmon/*/temp*_input"):
        for p in sorted(glob.glob(os.path.join(sys_root, pat))):
            raw = read_text(p)
            if raw is None:
                continue
            try:
                c = int(raw.strip()) / 1000.0
            except ValueError:
                continue
            if 0.0 <= c <= 200.0:
                vals.append(c)
        if vals:
            break
    return round(max(vals), 1) if vals else None


def collect_hostname():
    """r6b：socket.gethostname()；异常/空 → None。"""
    try:
        import socket
        h = socket.gethostname()
    except OSError:
        return None
    return h or None


def parse_netdev_totals(text, skip=("lo",)):
    """/proc/net/dev → (rx_bytes, tx_bytes) 非排除接口合计；无有效行 → None。

    每行 "iface: rx_bytes rx_packets rx_errs rx_drop rx_fifo rx_frame rx_compressed
    rx_multicast tx_bytes …"，toks[0]=rx_bytes、toks[8]=tx_bytes；默认排除 lo（回环非物理流量）。
    """
    if not isinstance(text, str):
        return None
    rx = tx = None
    for line in text.splitlines():
        if ":" not in line:
            continue
        iface, _, rest = line.partition(":")
        name = iface.strip().lstrip()
        if not name or name in skip:
            continue
        toks = rest.split()
        if len(toks) < 9:
            continue
        try:
            r = int(toks[0])
            t = int(toks[8])
        except ValueError:
            continue
        rx = (rx or 0) + r
        tx = (tx or 0) + t
    return (rx, tx) if rx is not None else None


def net_rate_kib_s(prev, cur, dt):
    """(ts0,rx0,tx0) 与 (rx1,tx1) 差值 → (rx_kib_s, tx_kib_s) 一位小数。

    无前像/dt<=0/计数回绕或网卡增删致负差 → (None, None)（本帧 null，下帧重基线）。
    """
    if not prev or not cur or dt is None or dt <= 0:
        return None, None
    _ts0, p_rx, p_tx = prev
    rx = (cur[0] - p_rx) / dt / 1024.0
    tx = (cur[1] - p_tx) / dt / 1024.0
    if rx < 0 or tx < 0:
        return None, None
    return round(max(0.0, rx), 1), round(max(0.0, tx), 1)


# 排除的虚拟/伪/网络文件系统（网络 fs 一并排除：失效挂载会让 statvfs 阻塞探针 tick）
EXCLUDED_FSTYPES = (
    "proc", "procfs", "sysfs", "devtmpfs", "devpts", "tmpfs", "cgroup", "cgroup2",
    "mqueue", "hugetlbfs", "debugfs", "tracefs", "securityfs", "pstore", "bpf",
    "autofs", "binfmt_misc", "configfs", "fusectl", "nsfs", "ramfs", "overlay",
    "squashfs", "efivarfs", "rpc_pipefs", "nfsd", "selinuxfs", "fuse.gvfsd-fuse",
    "nfs", "nfs4", "cifs", "smb3", "smb2", "glusterfs", "fuse.sshfs", "ceph", "9p", "afp",
)
DISK_MAX_ENTRIES = 8
# docker 注入的 resolv/hosts/hostname bind（真块设备 fstype 但非用户磁盘）
EXCLUDED_MOUNTS = ("/etc/hostname", "/etc/hosts", "/etc/resolv.conf")
_MOUNT_ESCAPES = {"\\040": " ", "\\011": "\t", "\\012": "\n", "\\134": "\\"}


def _unescape_mount(s):
    for k, v in _MOUNT_ESCAPES.items():
        s = s.replace(k, v)
    return s


def collect_disk(proc_root="/proc", statvfs=None):
    """r6b：真实磁盘列表 [{mount,total_kib,used_kib,avail_kib,used_pct}]（≤8 条，按设备去重）。

    /proc/mounts 缺失/不可读 → None（无信息）；解析成功但过滤后无有效项 → []（一致语义）。
    used=total−free、used_pct=used/(used+avail)*100（对齐 df 口径，root 保留块不计入 avail）；
    statvfs 失败/零容量设备逐项跳过不抛。statvfs 参数可注入（单测夹具）。
    """
    text = read_text(os.path.join(proc_root, "mounts"))
    if text is None:
        return None
    statvfs = statvfs or os.statvfs
    seen = set()
    out = []
    for line in text.splitlines():
        toks = line.split()
        if len(toks) < 3:
            continue
        dev, mnt, fstype = toks[0], _unescape_mount(toks[1]), toks[2]
        if fstype in EXCLUDED_FSTYPES or dev in ("-", "none") or not mnt.startswith("/"):
            continue
        if mnt in EXCLUDED_MOUNTS:
            continue
        if dev in seen:
            continue
        seen.add(dev)
        try:
            st = statvfs(mnt)
        except OSError:
            continue
        frsize = st.f_frsize or st.f_bsize
        if not frsize:
            continue
        total = st.f_blocks * frsize // 1024
        if total <= 0:
            continue
        avail = st.f_bavail * frsize // 1024
        used = total - st.f_bfree * frsize // 1024
        if used < 0:
            used = 0
        denom = used + avail
        out.append({"mount": mnt, "total_kib": total, "used_kib": used, "avail_kib": avail,
                    "used_pct": round(used * 100.0 / denom, 1) if denom > 0 else None})
        if len(out) >= DISK_MAX_ENTRIES:
            break
    return out


class HostSampler:
    """r6：主机指标采样。proc_root/sys_root 可注入（单测 mock 目录）。

    cpu_usage_pct＝/proc/stat 双采样差值：首帧无前快照 → null，此后每 tick 与上一 tick
    快照作差——采样节奏即探针主循环节拍（钳制 [0.5,4]s），无额外阻塞。
    """

    def __init__(self, proc_root="/proc", sys_root="/sys", statvfs=None):
        self.proc_root = proc_root
        self.sys_root = sys_root
        self._statvfs = statvfs
        self._prev_stat = None
        self._prev_net = None  # r6b：(ts, rx_bytes, tx_bytes)

    def sample(self):
        stat = parse_proc_stat_cpu(read_text(os.path.join(self.proc_root, "stat")))
        usage = cpu_usage_pct_from(self._prev_stat, stat)
        if stat is not None:
            self._prev_stat = stat
        cpuinfo = read_text(os.path.join(self.proc_root, "cpuinfo"))
        freq = None
        khz = read_text(os.path.join(self.sys_root,
                                     "devices/system/cpu/cpu0/cpufreq/scaling_cur_khz"))
        if khz is not None:
            try:
                freq = round(int(khz.strip()) / 1000.0, 1)
            except ValueError:
                freq = None
        if freq is None:
            freq = parse_cpuinfo_freq_mhz(cpuinfo)
        mi = parse_meminfo(read_text(os.path.join(self.proc_root, "meminfo")))
        mem_used = None
        if mi["mem_total_kib"] is not None and mi["mem_available_kib"] is not None:
            mem_used = mi["mem_total_kib"] - mi["mem_available_kib"]
        swap_used = None
        if mi["swap_total_kib"] is not None and mi["swap_free_kib"] is not None:
            swap_used = mi["swap_total_kib"] - mi["swap_free_kib"]
        host = parse_loadavg(read_text(os.path.join(self.proc_root, "loadavg")))
        host.update({
            "cpu_model": parse_cpuinfo_model(cpuinfo),
            "cpu_freq_mhz": freq,
            "cpu_usage_pct": usage,
            "mem_total_kib": mi["mem_total_kib"],
            "mem_used_kib": mem_used,
            "mem_available_kib": mi["mem_available_kib"],
            "swap_total_kib": mi["swap_total_kib"],
            "swap_used_kib": swap_used,
            "uptime_s": parse_uptime_s(read_text(os.path.join(self.proc_root, "uptime"))),
            "cpu_temp_c": collect_cpu_temp_c(self.sys_root),
        })
        # r6b：hostname＋net 双采样速率＋disk 列表
        host["hostname"] = collect_hostname()
        net = parse_netdev_totals(read_text(os.path.join(self.proc_root, "net", "dev")))
        now = time.time()
        rx_kib_s, tx_kib_s = net_rate_kib_s(self._prev_net, net,
                                            (now - self._prev_net[0]) if (net and self._prev_net) else None)
        if net is not None:
            self._prev_net = (now, net[0], net[1])
        host["net_rx_kib_s"] = rx_kib_s
        host["net_tx_kib_s"] = tx_kib_s
        host["disk"] = collect_disk(self.proc_root, statvfs=self._statvfs)
        return {k: host.get(k) for k in HOST_KEYS}


# ---------- 探针主体 ----------

class Probe:
    def __init__(self, env, adapter, log=print):
        self.env = env
        self.adapter = adapter
        self.log = log
        self.nvml = NvmlSampler(log=log, row_gpus=env.get("row_gpus"))
        self.commands = CommandHandler(env["cmd_log"], env.get("p8_cmd_file"), env.get("p8_stub"))
        self.seq = 0
        self.pending_results = []
        self.running = True
        self.engine_state = self.adapter.new_state()
        # r5：启动参数惰性解析＋解析成功即缓存（PID1 exec 竞态下前几帧可为 null）
        self.startup = None
        self.startup_done = False
        # r6：主机指标采样器（/proc/stat 双采样跨 tick；首帧 cpu_usage_pct=null）
        self.host = HostSampler()
        # P2P 能力矩阵＋拓扑是静态能力：启动采一次缓存，随每帧上报；无 NVML / 开关关 → 空
        self.p2p = []
        self.topology = {}
        if env.get("p2p") and self.nvml.available:
            self.p2p = collect_p2p(self.nvml, log=log)
            self.topology = collect_topology()

    def build_frame(self, gpus, events):
        env = self.env
        engine = self.adapter.collect(env["engine_url"], env["engine_key"], self.engine_state)
        if not self.startup_done:  # r5：engine.startup 白名单上报
            toks, source = collect_startup_tokens(
                environ={"SM75_ENGINE_STARTUP_ARGS": env.get("startup_args_env") or ""})
            parsed = parse_startup_argv(toks)
            if parsed is not None:
                self.startup = parsed
                self.startup_done = True
                self.log(f"[probe] startup args captured source={source} args={len(parsed['args'])}")
        engine["startup"] = self.startup
        ts = time.time()
        util_any = any((g.get("util") or 0) > 0 for g in gpus)
        frame = {
            "schema": SCHEMA,
            "engine_id": env["engine_id"],
            "runtime": env["runtime"],
            "model": engine.get("model"),
            "model_access": build_model_access(env, engine.get("model"), ts),
            "ts": ts,
            "seq": self.seq,
            "probe": {"version": PROBE_VERSION, "interval_s": env["interval_s"]},
            "gpus": gpus,
            # r4：gpus 全卡不过滤；gpu_ids＝本行分配卡（PSTATE_GPUS，无则 null）；
            # gpus_scope="container"（容器 NVML 可见全卡）；ssd_kv/cacheSeconds 口径沿用 r3
            "gpu_ids": sorted(self.env["row_gpus"]) if self.env.get("row_gpus") else None,
            "gpus_scope": self.nvml.scope,
            # r6：host＝引擎所在主机指标（新增可选键；老消费端忽略未知键不崩；逐项缺失 null）
            "host": self.host.sample(),
            "ssd_kv": engine.get("ssd_kv"),
            "cacheSeconds": engine.get("cache_seconds"),
            "p2p": self.p2p,
            "topology": self.topology,
            "engine": engine,
            "power": self._power_frame(util_any),
            "capabilities": engine.get("capabilities") or {},
            "command_results": self.pending_results,
            "events": events,
        }
        engine.pop("capabilities", None)
        engine.pop("model", None)
        return frame

    def _power_frame(self, util_any):
        env = self.env
        if env.get("p8_stub"):
            return {
                "mode": "pstate",
                "state": "active" if util_any else "idle",
                "pstate_low": 8,
                "pstate_high": 16,
                "idle_timeout_s": env.get("idle_timeout_s", 1800),
                "idle_remaining_s": None,  # 旧桩：真实空闲计时在面板/引擎侧，留后续
            }
        # 实接：读 pstate-supervisor 写的状态文件（缺失/损坏容忍，不崩）
        state = None
        idle_timeout = env.get("idle_timeout_s")
        idle_remaining = None
        try:
            with open(env["pstate_state_file"], encoding="utf-8") as f:
                doc = json.load(f)
            mode = doc.get("mode")
            if mode in ("idle", "active"):
                state = mode
            elif mode:
                state = "pending"
            if isinstance(doc.get("idle_timeout"), (int, float)):
                idle_timeout = doc["idle_timeout"]
            if isinstance(doc.get("idle_remaining"), (int, float)):
                idle_remaining = doc["idle_remaining"]
        except (OSError, ValueError):
            pass
        return {
            "mode": env.get("power_mode") or "pstate",
            "state": state,
            "pstate_low": env.get("pstate_low", 8),
            "pstate_high": env.get("pstate_high", 16),
            "idle_timeout_s": idle_timeout,
            "idle_remaining_s": idle_remaining,
        }

    def post_frame(self, frame):
        url = self.env["panel_url"]
        body = json.dumps(frame, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.env.get("token"):
            headers["Authorization"] = "Bearer " + self.env["token"]
        req = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=1.0) as resp:
                data = json.loads(resp.read().decode("utf-8") or "{}")
            self.seq += 1
            self.pending_results = []
            return data
        except Exception as exc:
            self.log(f"[probe] POST 失败（丢弃本帧）: {type(exc).__name__}: {exc}")
            self.seq += 1
            self.pending_results = []
            return None

    def handle_commands(self, resp):
        if not isinstance(resp, dict):
            return
        for cmd in resp.get("commands") or []:
            self.pending_results.append(self.commands.execute(cmd))

    def tick(self):
        gpus, events = self.nvml.sample()
        frame = self.build_frame(gpus, events)
        if self.env.get("dry_run"):
            self.seq += 1
            self.pending_results = []
            print(json.dumps(frame, ensure_ascii=False))
            return None
        resp = self.post_frame(frame)
        self.handle_commands(resp)
        return frame

    def run(self):
        def stop(signum, _frame):
            self.log(f"[probe] 收到信号 {signum}，干净退出")
            self.running = False
        for sig in (getattr(signal, "SIGINT", None), getattr(signal, "SIGTERM", None)):
            if sig is not None:
                try:
                    signal.signal(sig, stop)
                except (ValueError, OSError):
                    pass
        while self.running:
            t0 = time.time()
            try:
                self.tick()
            except Exception as exc:
                self.log(f"[probe] 帧异常（不退出）: {type(exc).__name__}: {exc}")
            time.sleep(max(0.0, self.env["interval_s"] - (time.time() - t0)))
        if self.nvml.available:
            try:
                self.nvml.n.nvmlShutdown()
            except Exception:
                pass


# ---------- env 与入口 ----------

def env_from_os(environ=None):
    e = environ if environ is not None else os.environ
    runtime = (e.get("SM75_ENGINE_RUNTIME") or "").strip().lower()
    raw_engine_url = (e.get("SM75_ENGINE_URL") or "").strip()
    raw_advertise_url = (e.get("SM75_ENGINE_ADVERTISE_URL") or "").strip()
    raw_advertise_host = (e.get("SM75_ENGINE_ADVERTISE_HOST") or "").strip()
    env = {
        "panel_url": e.get("SM75_PANEL_URL") or "",
        "token": e.get("SM75_PANEL_TOKEN") or "",
        "engine_id": e.get("SM75_ENGINE_ID") or "unknown",
        "runtime": runtime,
        "engine_url": derive_engine_url(
            raw_engine_url, e.get("SM75_PANEL_URL"), e.get("SM75_ENGINE_PORT"),
            worker_ip=primary_worker_ip(),
        ),
        # r3：行 GPU 过滤集（PSTATE_GPUS）；engine_url_set 仍只认真实显式设置（model_access 门不变）
        "row_gpus": parse_row_gpus(e.get("PSTATE_GPUS")),
        # SM75_ENGINE_URL 或 advertise 任一显式设置才产出 model_access（否则 null）
        "engine_url_set": bool(raw_engine_url) or bool(raw_advertise_url) or bool(raw_advertise_host),
        "advertise_url": raw_advertise_url,
        "advertise_host": raw_advertise_host,
        "engine_model": (e.get("SM75_ENGINE_MODEL") or "").strip(),
        "engine_key": e.get("SM75_ENGINE_KEY") or "",
        "model_access": (e.get("SM75_PROBE_MODEL_ACCESS") or "1") == "1",
        # r5：钳制（原 [1,10]；r6c 下限 1.0→0.5，即 [0.5,4]），非法→默认 2，越界钳制并写日志
        "interval_s": clamp_interval_s(e.get("SM75_PROBE_INTERVAL_S")),
        # r5：entrypoint 翻译后的启动参数（env 备胎源；proc1 优先）
        "startup_args_env": (e.get("SM75_ENGINE_STARTUP_ARGS") or "").strip(),
        "p2p": (e.get("SM75_PROBE_P2P") or "1") == "1",
        "cmd_log": e.get("SM75_PROBE_CMD_LOG") or "/tmp/sm75-probe-commands.jsonl",
        "idle_timeout_s": float(e.get("SM75_PROBE_IDLE_TIMEOUT_S") or 1800),
        "p8_cmd_file": e.get("SM75_PROBE_P8_CMD_FILE") or "/tmp/pstate-command.json",
        "pstate_state_file": e.get("SM75_PROBE_PSTATE_STATE_FILE") or "/tmp/pstate-state.json",
        "p8_stub": (e.get("SM75_PROBE_P8_STUB") or "0") == "1",
        "dry_run": False,
    }
    try:
        env["pstate_low"] = int(e.get("PSTATE_LOW") or 8)
        env["pstate_high"] = int(e.get("PSTATE_HIGH") or 16)
    except ValueError:
        env["pstate_low"], env["pstate_high"] = 8, 16
    env["power_mode"] = e.get("POWER_MODE") or "pstate"
    if not env["panel_url"]:
        env["dry_run"] = True
    return env


def detect_runtime(env, log=print):
    """按 /metrics 内容探测：fastllm_→fl；sm75_rt_→rt；vllm:→sm75。失败默认 sm75。"""
    try:
        text = fetch_metrics(env["engine_url"], env["engine_key"])
    except Exception as exc:
        log(f"[probe] 自动探测失败（默认 sm75）: {exc}")
        return "sm75"
    if "fastllm_" in text:
        return "fl"
    if "sm75_rt_" in text:
        return "rt"
    return "sm75"


def fetch_metrics(engine_url, engine_key):
    url = engine_url + "/metrics"
    headers = {}
    if engine_key:
        headers["Authorization"] = "Bearer " + engine_key
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=1.0) as resp:
        return resp.read().decode("utf-8", "replace")


def get_adapter(runtime, log=print):
    if runtime == "fl":
        from adapters_fastllm import FastllmAdapter
        return FastllmAdapter(log=log)
    from adapters_vllm import VllmAdapter
    return VllmAdapter(log=log, rt=(runtime == "rt"))


def main(argv=None):
    log = lambda *a: print(*a, file=sys.stderr)
    env = env_from_os()
    if env["dry_run"]:
        log("[probe] 未设置 SM75_PANEL_URL：进入 dry-run（仅打印帧、不上报）。退出码沿用 0。")
    if not env["runtime"]:
        env["runtime"] = detect_runtime(env, log=log)
        log(f"[probe] 自动探测 runtime={env['runtime']}")
    adapter = get_adapter(env["runtime"], log=log)
    probe = Probe(env, adapter, log=log)
    log(f"[probe] 启动 v{PROBE_VERSION} runtime={env['runtime']} interval={env['interval_s']}s "
        f"panel={'dry-run' if env['dry_run'] else env['panel_url']} nvml={probe.nvml.available}")
    probe.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
