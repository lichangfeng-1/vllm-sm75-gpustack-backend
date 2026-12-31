# sm75-engine-probe（v1.1.0）

统一引擎探针：一份包三线共用（SM75 vLLM / RT / fastllm），面板监测数据全部经探针上报，面板不直连引擎取指标。
协议：schema `sm75.probe.v1`（帧 JSON 见下）。
**状态：v1.1.0-r6c 已集成进镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c` 并部署；v1.1.0 起新增跨机 `SM75_ENGINE_ADVERTISE_URL/HOST` 覆盖 `model_access.baseUrl`（内部抓取仍用 `SM75_ENGINE_URL`）。**

## 文件表

| 文件 | 用途 |
|---|---|
| `probe_core.py` | env 解析、Prometheus 文本解析、NVML 采样（passive）、统一帧构造、POST 上报、命令白名单处理（桩）、守护循环、runtime 自动探测、advertise 地址解析（跨机 model_access.baseUrl） |
| `adapters_vllm.py` | vLLM 适配器（SM75 与 RT 共用）：解析 `vllm:*` 全指标＋60s 滚动窗口算速率/命中率；直方图给当前累计快照 |
| `adapters_fastllm.py` | fastllm 适配器：仅 3 指标（`fastllm_requests_total/active_requests/last_request_unix_seconds`），其余 null |
| `sm75_engine_probe.py` | 入口薄壳（等价 `python -m probe_core` 亦可） |
| `pstate-supervisor.sh` | 容器内 P-State 监督器：消费命令文件 `/tmp/pstate-command.json`（`PSTATE_CMD_FILE` 可覆盖，默认见 `pstate-supervisor.sh` 头部），写状态文件，起停 `nvidia-pstated` |
| `deploy/` | 部署脚本 `deploy-probe.sh`（sidecar/overlay/check/uninstall/verify-bundle）、wrapper `probe-entrypoint.sh`、`build-manifest.sh`、`README.md` |
| `p8/` | P8 离线件：`nvidia-pstated` v1.0.9（sha `4bf5b5eb…`，GPL-3.0-only）＋`NOTICE`/`nvidia-pstated.NOTICE`＋`LICENSE-GPL-3.0.txt`＋`env.p8.example` |
| `manifest.json` | 探针包清单（`sm75.probe.bundle.v1`；版本/逐件 sha/P8/compat；由 `deploy/build-manifest.sh` 生成） |
| `tests/smoke_test.py` | 冒烟：假 pynvml／vllm 真实样本／FL 构造样本／mock panel 命令回执（stub 面）／dry-run |
| `tests/test_probe_commands.py` | 命令测试：CommandHandler 实接（原子写命令文件＋回执＋校验）与 power 段读 state 文件 |
| `tests/test_probe_p2p.py` | P2P 测试：mock pynvml 能力矩阵（0/非 0/异常→None/tuple 常量兜底）＋mock nvidia-smi topology 4 键＋env 默认开/0 关/无 NVML 随帧上报 |
| `tests/test_probe_model_access.py` | 模型接入（model_access）测试：帧顶层 `model_access`（URL 归一化／env 缺失→null／model 回退链／hasKey／不泄 Key／开关 0／⑧跨机 advertise URL/HOST 覆盖与抓取分离） |
| `tests/test_panel_sidecar_advertise.py` | panel-sidecar 测试：`engine_environment`/`launch_engine_sidecars` 透传 advertise env 且内部 `SM75_ENGINE_URL` 仍映射 127.0.0.1 |
| `tests/test_deploy_probe.sh` | deploy-probe.sh/wrapper/P8 打包/manifest 单测（mock docker） |
| `tests/test_p8_supervisor.sh` | mock 全链路：supervisor T1–T7（PATH 前置 mockbin，不触真实 nvidia 工具；T7 为 r6c curl 不可用→python3 ready） |
| `tests/mockbin/nvidia-pstated`、`nvidia-smi` | 测试桩：记录 argv／固定 util=0；绝不触真实 GPU |
| `tests/sample_vllm_metrics.txt` | 生产 `/metrics` 真实样本子集（17 指标族，脱敏仅指标文本） |
| `tests/test_probe_frame_fields.py` | 帧字段契约测试：gpus 全卡＋gpu_ids 行标记＋scope＋ssd_kv/cacheSeconds＋engine_url 派生 |
| `tests/test_probe_startup_args.py` | 启动参数测试：argv 白名单解析／别名归一／basename／脱敏／env 回退 |
| `tests/test_probe_host_metrics.py` | 主机指标测试：/proc·/sys mock 夹具；stat 双采样差值／mem·swap 派生／温度择优与剔异常／缺失与无权限→null／HOST_KEYS 形状与帧接线 |
| `tests/test_probe_host_ext.py` | 主机指标增补测试（r6b）：hostname 形状／netdev 解析与排除 lo／跨 tick 速率与除零与回绕守卫／disk 去重·排除·上限·df 口径·statvfs 注入／17 键与 normalizeHost 白名单对齐 |

## env（GPUStack 模型行注入，唯一真相源）

| 变量 | 默认 | 说明 |
|---|---|---|
| `SM75_PANEL_URL` | 无 | 上报地址；**未设置＝dry-run**（帧打印 stdout、不 POST，进程不崩） |
| `SM75_PANEL_TOKEN` | 空 | Bearer；空则不带鉴权头；值不打印 |
| `SM75_ENGINE_ID` | `unknown` | 模型行名 |
| `SM75_ENGINE_RUNTIME` | 空＝自动探测 | `sm75/rt/fl`；探测：`/metrics` 含 `fastllm_`→fl、`sm75_rt_`→rt、否则 sm75 |
| `SM75_ENGINE_URL` | `http://127.0.0.1:8000` | **内部抓取/监控地址**（入口脚本导出；`--host 0.0.0.0` 映 127.0.0.1）；`/metrics` 抓取只用它。未显式设置且无 advertise 时帧 `model_access=null` |
| `SM75_ENGINE_ADVERTISE_URL` | 无 | 跨机对外地址（完整 URL，如 `http://<GPU机>:<port>` 或 GPUStack 网关）；**只覆盖 `model_access.baseUrl`**，不改内部抓取；优先级最高；显式但非法 → `model_access=null`（不回退内部 127 地址） |
| `SM75_ENGINE_ADVERTISE_HOST` | 无 | 只替换 host（`host` 或 `host:port`；未带端口沿用 `SM75_ENGINE_URL` 端口，scheme 沿用其 http/https 否则 http）；`SM75_ENGINE_ADVERTISE_URL` 优先；非法 → `model_access=null` |
| `SM75_ENGINE_MODEL` | 空 | 模型接入上报的优先模型名；缺失回退 `/metrics` 模型名，再回退 `SM75_ENGINE_ID` |
| `SM75_ENGINE_KEY` | 空 | 引擎 Bearer key（实测 /metrics 匿名可读）；帧内只上报 `hasKey` 布尔，不含值 |
| `SM75_PROBE_MODEL_ACCESS` | 1 | 帧 `model_access` 开关；显式 `0` 时发 `null`（回退面） |
| `SM75_PROBE_INTERVAL_S` | 2 | 钳制 [0.5,4]s（默认 2；r6c 起下限 0.5；非法→2，越界钳制并写日志） |
| `SM75_PROBE_P2P` | 1 | 启动采一次 P2P 能力矩阵＋topology 并缓存、随每帧上报（字段形状见下）；显式 `0` 关闭（帧 `p2p:[]`/`topology:{}`） |
| `SM75_PROBE_CMD_LOG` | `/tmp/sm75-probe-commands.jsonl` | 命令桩记录（JSONL：ts/id/op/args；仅 stub 模式写） |
| `SM75_PROBE_IDLE_TIMEOUT_S` | 1800 | 帧 `power.idle_timeout_s` 透传值（无 state 文件时的缺省） |
| `SM75_PROBE_P8_CMD_FILE` | `/tmp/pstate-command.json` | 实接模式：命令下发目标文件（与 supervisor 的 `PSTATE_CMD_FILE` 同路径） |
| `SM75_PROBE_PSTATE_STATE_FILE` | `/tmp/pstate-state.json` | 实接模式：power 段读取的状态文件（与 supervisor 的 `PSTATE_STATE_FILE` 同路径） |
| `SM75_PROBE_P8_STUB` | 0 | =1 回退旧桩（写 CMD_LOG＋power 段 util 近似），用于回退面 |

supervisor 侧 env（`pstate-supervisor.sh`）：`PSTATE_CMD_FILE`／`PSTATE_STATE_FILE`／`PSTATE_PID_FILE`（默认 `/tmp/pstate-supervisor.pid`）路径可覆盖；`PSTATE_GPUS/HIGH/LOW/IDLE_TIMEOUT/UTIL/CONFIRM/POLL/METRICS_URL` 默认值见 `pstate-supervisor.sh` 头部。

## 启动方式

镜像内放 `/opt/sm75-workbench/probe/`，entrypoint 后台拉起、不阻塞引擎：

```sh
python3 -I -c "import sys; sys.path.insert(0, '/opt/sm75-workbench/probe'); from probe_core import main; sys.exit(main())" >>/var/log/sm75-probe.log 2>&1 &
```

> `-I` 隔离模式不把脚本目录加入 `sys.path`，故用 `-c` 显式 `sys.path.insert`（与 `deploy/probe-entrypoint.sh` 同款）；`sm75_engine_probe.py` 薄壳适合不带 `-I` 的 `python3 sm75_engine_probe.py`（或 `PYTHONPATH=. python3 -m probe_core`）。

## 命令面

白名单 `p8`／`active`／`set_idle_timeout(seconds 30–86400)`（与面板 `engine-report.mjs` 同口径）。实接模式：探针把命令**原子写**（tmp+fsync+rename）到 `SM75_PROBE_P8_CMD_FILE`——`set_idle_timeout` 写 `{"action":"config","idle_timeout_s":N}`，其余写 `{"action":"<op>"}`，均带 `id`/`ts`；回执 `{id, ok:true, result:{written}}`；越界 seconds 回 `ok:false,error:"invalid_seconds"`；未知 op 回 `ok:false`。同容器 `pstate-supervisor.sh` 每轮消费命令文件（读后删）并执行：`p8`→强制 idle(-psl 8)、`active`→回 16、`config`→运行期改 `IDLE_TIMEOUT`（30–86400 越界忽略）；空闲到点自动 idle。`power` 段从状态文件读真实 `state/idle_timeout_s/idle_remaining_s`（缺失/损坏容错，`state=null`）。`SM75_PROBE_P8_STUB=1` 回退旧桩。

## P2P/topology 上报（默认开）

`SM75_PROBE_P2P` 非 `"0"`（默认开）且 NVML 可用时，`Probe` 启动采一次并缓存（静态能力），每帧带：

- `frame["p2p"]`：`[{"source": i, "target": j, "read": <int|null>, "write": <int|null>}, …]`——所有 `i≠j` 有序卡对，`nvmlDeviceGetP2PStatus`（`NVML_P2P_CAPS_INDEX_READ/WRITE`，pynvml 常量 tuple 形态取首元素）；0=支持，非 0 原样保留（如 3=不可用），取不到→`null`。与旧 `console/hardware.py --p2p` 同口径：**驱动能力状态，非实测带宽/引擎传输证明**。
- `frame["topology"]`：`{"matrix": {...}, "read": {...}, "write": {...}, "pcie": {...}}`——对应 `nvidia-smi topo -m` / `-p2p r` / `-p2p w` / `-p2p p`；每项 `{"command","output","error","exitCode"}`，超时 3s／缺命令时该项 `{"command","error"}`（不抛异常）。
- 无 NVML 或 `SM75_PROBE_P2P=0` → `p2p: []`、`topology: {}`，不调用 `nvidia-smi`。

面板侧消费（已确认无需改）：`console/probe-summary.mjs hardwareFromProbe()` 透传 `p2p/topology`；`console/public/p2p-copy.js` 有数据时走「P2P 有效 / 部分或全部不可用 / 无法判定」分支，topology 显示 `output`；空数据仍走「探针未上报」兜底文案。

## 模型接入默认参数上报（帧顶层 `model_access`）

每帧顶层带 `model_access`（对象或 `null`），**只上报默认接入参数、不含 Key 值**（Key 仅体现为 `hasKey` 布尔）：

```json
"model_access": {
  "provider": "gpustack-engine",
  "name": "GPUStack 引擎",
  "api": "openai-completions",
  "baseUrl": "http://<GPU机>:8000/v1",
  "models": ["Qwen4-35B-A3B-FP8"],
  "hasKey": false,
  "source": "probe",
  "updatedAt": 1798292000.123
}
```

- `baseUrl`：优先级 `SM75_ENGINE_ADVERTISE_URL` > `SM75_ENGINE_ADVERTISE_HOST`（沿用 `SM75_ENGINE_URL` 的 scheme/port；host 可带 `:port`/IPv6 `[addr]:port`）> `SM75_ENGINE_URL`；归一化——去尾 `/`；路径不以 `/v1` 结尾则补 `/v1`（已含不重复）；非法（非 http/https、host 缺失、端口非法）→ `model_access: null`。**显式 advertise 非法时不回退**（避免误把内部 127 地址当对外地址）。**advertise 只影响 `baseUrl`**，内部 `/metrics` 抓取仍用 `SM75_ENGINE_URL`。`engine_url_set`＝`SM75_ENGINE_URL`/`SM75_ENGINE_ADVERTISE_URL`/`SM75_ENGINE_ADVERTISE_HOST` 任一显式设置；全未设 → `model_access: null`。
- 跨机示例（控制面与 GPU 机分离）：

```sh
SM75_ENGINE_URL=http://127.0.0.1:8000                 # 容器内抓取 /metrics（0.0.0.0 由入口映成 127）
SM75_ENGINE_ADVERTISE_URL=http://<GPU机>:8000         # 帧 model_access.baseUrl → http://<GPU机>:8000/v1
# 或只换 host：SM75_ENGINE_ADVERTISE_HOST=<GPU机>（端口沿用 SM75_ENGINE_URL；host:port 显式指定优先）
```

- `models`：回退链 `SM75_ENGINE_MODEL` → 适配器 `/metrics` 模型名（`engine.get("model")`）→ `SM75_ENGINE_ID`（占位 `unknown` 不算）；过滤空串、去重保序，取首个非空项（保留 list 形态）；全无 → `null`。
- `hasKey`：`bool(SM75_ENGINE_KEY)`，**不得把 Key 值/任何凭据放入帧**。
- `provider`/`name`/`api`/`source` 固定为 `gpustack-engine`／`GPUStack 引擎`／`openai-completions`／`probe`；`updatedAt`＝当前帧 `ts`（epoch 秒，float）。
- env 缺失/非法或模型为空 → `model_access: null`（不抛异常、不造默认值）；`SM75_PROBE_MODEL_ACCESS=0` 同样发 `null`；探针其余帧行为不变。
- 面板侧消费：`console/engine-report.mjs` 透传附加顶层字段；设置页「默认接入（来自引擎探针）」消费。

## 主机指标上报（帧顶层 `host`；r6b 追加 hostname/net/disk）

引擎所在主机的 CPU/内存/负载/uptime/温度＋主机名/网络速率/磁盘列表
（字段对齐面板 `console/probe-summary.mjs` `normalizeHost` 17 键白名单）。
纯 stdlib 读 `/proc` 与 `/sys` 文本，
**逐项宽容**：文件缺失/无权限/格式非法 → 该项 `null`，绝不抛错、不影响其余帧字段。
新增可选键，**不升协议版本**（schema 仍 `sm75.probe.v1`，老面板忽略未知键不崩）。

| 键 | 来源 | 语义 |
|---|---|---|
| `cpu_model` | `/proc/cpuinfo` 首个 `model name` | 型号串；无（如 ARM）→ null |
| `cpu_freq_mhz` | `/sys/.../cpu0/cpufreq/scaling_cur_khz` 优先，否则 cpuinfo `cpu MHz` 全核均值 | MHz，一位小数 |
| `cpu_usage_pct` | `/proc/stat` 首行 `cpu ` 双采样差值 | busy=total−idle−iowait（top 口径）；**跨 tick 作差**（节奏＝探针 interval 钳 [0.5,4]s），首帧 null；钳 [0,100] 一位小数 |
| `load1/load5/load15` | `/proc/loadavg` 前三值 | float，逐项独立容错 |
| `mem_total_kib` / `mem_available_kib` | `/proc/meminfo` `MemTotal`/`MemAvailable` | KiB 整数 |
| `mem_used_kib` | 派生 `total − available` | available 缺失 → null（不降级用 MemFree 造近似） |
| `swap_total_kib` / `swap_used_kib` | `SwapTotal` 与 `SwapTotal−SwapFree` | 无 swap 时 used=0（非 null）；任一缺失 → null |
| `uptime_s` | `/proc/uptime` 首值 | 秒，一位小数 |
| `hostname` | `socket.gethostname()` | r6b：主机名串；异常→null |
| `net_rx_kib_s` / `net_tx_kib_s` | `/proc/net/dev` 跨 tick 双采样差值 ÷ Δt ÷ 1024 | r6b：非 `lo` 接口 rx/tx 字节合计速率；**首帧 null**；计数回退（网卡增删）→ 该帧 null 重基线 |
| `disk` | `/proc/mounts`＋`os.statvfs` | r6b：数组 ≤8 条，元素 `{mount,total_kib,used_kib,avail_kib,used_pct}`；按设备去重；排除虚拟与网络 fs（proc/sysfs/tmpfs/overlay/cgroup/nfs/cifs…，网络 fs 排除兼防失效挂载 statvfs 阻塞）与 docker bind 三件套（/etc/hostname·hosts·resolv.conf）；`used=total−free`、`used_pct=used/(used+avail)*100`（对齐 df）；`mounts` 缺失→null、过滤后无有效项→`[]` |
| `cpu_temp_c` | 可选：`/sys/class/thermal/thermal_zone*/temp` 优先，否则 `/sys/class/hwmon/*/temp*_input` | 毫一度→℃；有效域 [0,200] 剔除哨兵值（如 −40）；多取最大；**容器内 /sys 该路径常未挂载 → null 是常态** |

**容器视图说明**：探针在引擎容器内读取的 `/proc` 是**该容器的命名空间视图**——按 Linux 通行语义，
无特殊挂载时 `/proc/meminfo`、`/proc/loadavg`、`/proc/uptime`、`/proc/stat` 反映**宿主机全局值**
（/proc 非 cgroup 配额视图，容器 mem limit 不会体现在 MemTotal）。
cgroup 限额如需另读 `/sys/fs/cgroup`（未实现，留后续）。
**net/disk 的命名空间口径**：`/proc/net/dev` 与 `/proc/mounts` 是**容器 netns/mountns 视图**——
host 网络模式的容器＝宿主机接口与挂载；bridge/独立 netns 容器只见 veth 计数（非物理网卡总量）；
mountns 内可见宿主挂载取决于 GPUStack 容器挂载配置，故 `disk` 以「该探针可见的文件系统」为准，
展示窗文案不宜直接写「宿主机磁盘」。`hostname` 为容器 UTS 视图（host 网络模式下通常＝宿主机名）。
`cpu_temp_c` 取决于宿主是否把 thermal/hwmon 节点透传进容器（容器默认不可读 → null）。

## 已知限制

1. 直方图（ttft/itl/e2e/queue、prompt/generation 长度）上报**当前累计快照** `{buckets:{le:cum}, sum, count}`（毫秒换算已做：秒×1000；长度分布原样）；面板侧需按 seq/接收时间做窗口差分才能得趋势——协议 §二允许等价 bucket 结构。
2. `prefill_tps≈Δprompt_tokens/Δt、decode_tps≈Δgeneration_tokens/Δt`（60s 滚动窗），与 dashboard 口径对齐前留真机对拍项。
3. `power` 段（实接模式）读 supervisor 状态文件，`state/idle_timeout_s/idle_remaining_s` 为真实值；supervisor 未运行时 `state=null`（stub 模式仍按 GPU util 近似）。
4. `vllm:sm75_request_*`（dashboard 引用的扩展指标）在 2026-12-25 实测样本中**未出现**（139 个 `vllm:` 族均为标准族）；适配器暂不解析该前缀，出现时可低成本追加。
5. RT 样本为源码构造；`sm75_rt_*` 附加项未映射，探测逻辑已预留。
6. NVML 失败/缺 pynvml → `gpus:[]`＋日志，不影响循环；P2P/topology 同上置空（`p2p:[]`、`topology:{}`），不调 `nvidia-smi`。
7. 崩溃自重启：靠守护循环内异常捕获＋entrypoint 后台拉起；无独立监督器。

## 测试

```
python3 -B -I tests/smoke_test.py            # 26 PASS / 0 FAIL
python3 -B -I tests/test_probe_commands.py   # 18 PASS / 0 FAIL（命令实接＋power 段）
python3 -B -I tests/test_probe_p2p.py        # 24 PASS / 0 FAIL（P2P 矩阵＋topology＋随帧上报）
python3 -B -I tests/test_probe_model_access.py  # 62 PASS / 0 FAIL（model_access 默认接入＋跨机 advertise 覆盖）
python3 -B -I tests/test_panel_sidecar_advertise.py  # 20 PASS / 0 FAIL（panel-sidecar 透传 advertise）
python3 -B -I tests/test_probe_frame_fields.py  # 17 tests OK（帧字段契约）
python3 -B -I tests/test_probe_startup_args.py  # 20 tests OK（engine.startup 白名单＋interval [0.5,4] 边界）
python3 -B -I tests/test_probe_host_metrics.py  # 21 tests OK（r6 主机指标；/proc·/sys mock 夹具）
python3 -B -I tests/test_probe_host_ext.py      # 16 tests OK（r6b hostname/net/disk；statvfs 注入）
bash tests/test_p8_supervisor.sh         # 20 PASS / 0 FAIL（T1–T7，PATH 前置 mockbin）
bash tests/test_deploy_probe.sh          # 223 PASS / 0 FAIL（deploy-probe/wrapper/P8/manifest；mock docker）
# 合计 467 项：224 项 Python 测试（smoke 26＋命令 18＋P2P 24＋model_access 62＋sidecar 20＋帧字段 17＋启动参数 20＋主机指标 21＋主机增补 16）＋243 项 shell（20＋223）；全部 0 FAIL。跑完测试先删除 __pycache__ 再执行 check --bundle/verify-bundle（检查器把 __pycache__/*.pyc 判为全集外文件；-B 已禁写字节码）。
```

## CHANGELOG

- **1.1.0-r6c（2026-12-29）**：① `pstate-supervisor.sh` `metrics_total()` 改 python3 urllib 优先
  （RT 镜像无 curl/wget：原 curl 实现恒失败 → ready 恒 0 → 手动 P8 被「activity detected」打回、
  自动 idle 永不触发），无 python3 才回退 curl；其余监督逻辑零改动；
  ② `SM75_PROBE_INTERVAL_S` 钳制下限 1.0→0.5（[0.5,4]，默认 2／上限 4 不变；面板 0.5s 轮询配套）；
  ③ `tests/test_p8_supervisor.sh` 增 T7（curl 不可用→python3 urllib ready 仍置位）。
- **1.1.0-r6b（2026-12-29）**：`host` 顶层追加 `hostname`、
  `net_rx_kib_s`/`net_tx_kib_s`（/proc/net/dev 跨 tick 双采样÷Δt÷1024，排除 lo，首帧 null，
  负差回退 null 重基线）、`disk[]`（/proc/mounts＋statvfs；设备去重；排除虚拟与网络 fs；
  ≤8 条；元素 mount/total_kib/used_kib/avail_kib/used_pct，used_pct 对齐 df）；共 17 键，
  严格对齐面板 `normalizeHost` 白名单；additive 不升协议（schema sm75.probe.v1、
  PROBE_VERSION 1.1.0 不变）。新增 tests/test_probe_host_ext.py。
- **1.1.0-r6（2026-12-29）**：帧顶层新增 `host` 对象（13 键：cpu_model/cpu_freq_mhz/
  cpu_usage_pct/load1-5-15/mem_total_kib/mem_used_kib/mem_available_kib/swap_total_kib/swap_used_kib/
  uptime_s/cpu_temp_c）；纯 stdlib，逐项缺失/无权限→null 不抛；cpu_usage_pct＝/proc/stat 跨 tick
  双采样差值（首帧 null）；温度 thermal 优先 hwmon 兜底、异常值剔除、容器不可读为常态；加可选键
  不升协议（schema 仍 sm75.probe.v1，PROBE_VERSION 仍 1.1.0）。新增 tests/test_probe_host_metrics.py。
- **1.1.0-r5（2026-12-28）**：`SM75_PROBE_INTERVAL_S` 钳制 [1,4]；帧 `engine.startup`
  启动参数白名单（proc1 优先＋env 回退，--api-key 脱敏占位）。
- **1.1.0-r4（2026-12-28）**：gpus 容器全卡不过滤＋gpu_ids 行标记＋gpus_scope=container。
