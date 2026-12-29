# GPUStack 运维速查（部署 / 切换 / 取证）

> 适用于 GPUStack 托管 vLLM 的场景。敏感信息一律用 `<HOST>`、`<CONTAINER>`、`<KEY>` 占位。

## 一、模型行与版本卡（配置改动的唯一正路）

- **配置只在 API/面板改**（直写 DB 不生效）。
- **版本卡四步法**（换镜像/后端版本）：
  1. `GET` 整表备份（字节数＋sha 落盘）；
  2. 新表＝现读全表＋新卡（代码构造性保证，禁手拼——丢卡不可恢复）；
  3. `PUT` 后**回读**并做 DB 直读复核（lost=[]、old_changed=0）；
  4. 模型行/引用改指新卡 → 重启生效。
- **整档 PUT 语义**：只发部分字段常得 422；改 env/参数也要整档；`replicas` 变更同理。
- **env 改动不自动重建**：需 replicas 0→1。改参数/env 后必须现读 `/proc/1/cmdline` 与进程 env 验证。

## 二、容器生命周期（决定"注入能不能留"）

| 操作 | 可写层 | 注入件 | 备注 |
|---|---|---|---|
| `docker restart` | 保留 | **存活** | 实验注入的正路；重启后 9 秒可验 sha |
| 平台 stop/start | 销毁重建 | **丢失** | 八卡约 15–17 秒归零；start→READY 约 130–180 秒 |
| 平台改镜像/版本卡 | 销毁重建 | 丢失 | 镜像层接管 |

- 引擎端口随重建轮换（40000↔40001 常见）——**每次现读**，不要缓存。
- 平台"stop"会**回收实例日志目录**（`serve/<名>.<序号>/`）⇒ 实验档必须**边起边采**（起服瞬间开始 tail 到本地）。
- **实例日志优先走 API**（2026-12-15 实测）：`GET /v2/model-instances/{id}/logs?tail=N`（server 代理到 worker，返回纯文本）；支持 `previous=true`（**读上一次容器运行的日志——崩溃重启循环诊断的关键**）、`follow`、`source`、`offset/limit`；`/v2/model-instances/{id}/logs/download` 下载完整当前日志（该端点明确 no tail/follow/previous）。实例 id 由 `/v2/model-instances?model_id={model_id}` 取。
- 兜底（API 不可用/需原始文件时）：worker 数据目录宿主挂载（本线 `/data/gpustack-data-stage2 → /var/lib/gpustack`），实例日志在 `/var/lib/gpustack/log/serve/<实例名>.<序号>/0/{main.log,container.log}`（`docker exec sm75-gpustack-worker-v231 ls /var/lib/gpustack/log/serve/`）；`replicas=0` 后该目录被回收。
- 实例名后缀/容器 ID 每次重建都变——脚本里禁止写死。

## 三、探活与指标

- health：`http://<HOST>:<引擎端口>/health`（引擎只绑宿主内网 IP，`curl 127.0.0.1` 得 000 是假红）。
- 指标：`/metrics`（`vllm:num_requests_running`、`vllm:cache_config_info{…}` 里 kv 池/块/并发全都在）。
- 面板类前端 WS（如 `ws://…/api/remote.mux`）在引擎 restart 后断连——**测速/导出前刷新页面**。
- 面板"备注"栏是手填文本，不可当配置证据。

## 四、起服取证清单（每次重建都做）

```
1. 容器现读:  docker ps --format '{{.ID}} {{.Names}} {{.Status}}' | grep run-0
2. 镜像身份:  docker inspect <ID> --format '{{.Config.Image}}'
3. 关键日志:  GPU KV cache size / seat budget / kv lcm block sizes / group sizes
4. 池自洽:    用等式复核（块数×块大小−固定开销=可用 tokens；并发=总块/每请求块）
5. 标记门:    预期激活行出现、禁止行（fallback）0 命中
6. 冒烟:      1 短请求 + 1 并发档小测（首趟弃用）
```

## 五、构建烘焙层（薄层转正）

```dockerfile
ARG BASE_IMAGE=<现役在位 tag>       # 禁裸 sha 作 FROM（BuildKit 拒绝）
FROM ${BASE_IMAGE}
ARG BASE_IMAGE                       # FROM 后必须重声明，否则 LABEL 为空
LABEL <层名>.base="${BASE_IMAGE}" <层名>.rollback="previous tag kept on host"
COPY … /tmp/<层名>/
RUN set -eu; \
    test "$(sha256sum /tmp/<层名>/f.py | cut -d' ' -f1)" = "<修改后 sha>"; \
    cp /tmp/<层名>/f.py <目标路径>; python3 -m py_compile <目标路径>; \
    grep -qF "<新特征串>" <目标路径>; \
    sha256sum <目标路径>; rm -rf /tmp/<层名>; echo "<层标记>_OK"
```
- 构建脚本要取**真实 RC**（重定向日志取 $?，禁管道尾）；上传通道 base64→ssh stdin；包内/层内/清单三侧 sha 齐。
- 版本卡名、tag 名、行引用三者对得上；回退＝改回旧卡＋重启。

## 六、日志与证据

- 原始响应逐字节落盘（`*.raw/*.out/*.log`），异常也留。
- 抓取件按"正则抓已知行"写，勿依赖行号；新增日志行后用**改前改后同一抓取件 diff** 验证判据集合不变。
- 证据件（`SHA256SUMS*`、`*-raw*`、当日读数）永不改写，补写另开 vN。
## 七、给模型行挂 LMCache（GPUStack 原生缓存服务）的踩坑集（2026-12-13 实战·全部实撞）

**A. 创建 cache-service（`POST /v2/cache-services`）**
- `provider_version` 用自定义镜像时**必须填字符串 `custom`**（填 null → 400 `config.image is only applicable when provider_version is 'custom'`）。
- `config.parameters` 是 **dict**（`{"server":["--separate-object-groups"]}`）；传裸字符串 → 422 `Input should be a valid dictionary`。
- `config.l2_storages` 的 `fs_native` 后端**不收** `adapter_flag_enabled`（→ 400）。
- **`chunk_size` 必须＝引擎实读块大小 N**（GDN/混合模型：从部署日志 `Setting attention block size to N tokens to ensure that attention page size is >= mamba page size` 读；**官方参考表不可抄**——实读 528 vs 表里 544/784/944/768 全不符）。不配 → 缓存注册失败或「接了缓存始终不命中」（官方原文）。
- GDN 混合模型必须在 server 参数加 **`--separate-object-groups`**（默认关）。
- **改配置后必须删实例重建**才生效：`DELETE /v2/cache-services/{id}/instances/{instance_id}`（不是 `/v2/cache-service-instances/{id}`，那条只给 GET/PUT）。GPUStack 在 `state_message` 里会明说「configuration changed after instances started; delete instances to recreate」。

**B. 模型行挂载（`extended_kv_cache`）**
- `cache_service_id` **只在 `mode="shared"` 时有效**（默认 `local` → 400）。
- **必须去掉 `--kv-cache-memory-bytes`**：LMCache MP 经 POSIX fd 导入 KV（`enable_extensible_kv_cache`），要求按**实测内存**给 KV 池定尺；固定字节数覆盖 → `ValidationError: … kv_cache_memory_bytes overrides`。
- **必须去掉 `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`**：NIXL/IB 需要**注册固定物理页**，CUDA VMM 的 expandable segments 会**重映射 KV 虚拟地址**使注册失效 → `ValidationError: KV connector LMCacheMPConnector is incompatible with … expandable_segments:True`。（另一条路是开 cumem allocator/sleep mode，偏重。）
- 三条合起来＝**挂 LMCache 的三前置**：去 `kv-cache-memory-bytes`＋去 `expandable_segments`＋`chunk_size=N`&`--separate-object-groups`。给**既有生产行**加 LMCache 同样全部适用（原行参数一动就得重新评估容量口径）。

**C. 操作与判据**
- **崩溃循环中的实例调 `POST /v2/models/{id}/restart` 会 409**（旧 spec 继续重建）⇒ 改完行用 **`replicas=0` → 等 `/v2/model-instances?model_id=` 清空 → `replicas=1`** 强制按新 spec provision。
- **`cache-service healthy` ≠ 已挂载生效**。判据三层：①服务实例 healthy ②引擎日志出现 **`Using external LMCacheMPConnector from lmcache.integration.vllm.lmcache_mp_connector`**（出现 `falling back to builtin` ＝静默没生效）③`GET /v2/models/{id}/cache-metrics` 的命中率变化。
- **cache-server 会占每卡 0.5–1 GiB VRAM**（attach 本节点 GPU 开 CUDA IPC 句柄）；显存回收是 **best-effort**（引擎未正常关句柄时 KV 显存仍记在 cache server 名下）——八卡 16 GB 紧余量场景必须实测。
- LMCache 的 L1＝`--l1-size-gb`（主机内存）；L2＝磁盘（`fs_native` 溢写，「读取优先第一个条目、**写入写入所有条目**」＝同步双写，不要求先塞满）。
- 版本面：GPUStack 内置 provider 只列 0.5.6/0.5.4 且 runner 镜像最高 vLLM 0.33 ⇒ 要新版本必须 `custom`＋自建镜像（本次用 `nvidia/cuda` 系基座 + `pip install "lmcache[nixl]==0.5.9"`；lmcache 硬依赖 torch/cupy-cuda13x/cuda-python，纯 python 基座装不了；PEP668 需 `--break-system-packages`）。

## 八、行命名与备注约束（2026-12-15 实锤）

- **行名＝容器名/label 前缀**：Docker 只允许字母数字＋`_.-`、label ≤63 字符——**且容器名=行名+`-<5位hash>`（含连字符共 6-7 字符）⇒ 行名可用上限≈56 字符**（12-15 实测：59 字符行名起行炸 `Invalid label value '…-qrep-9p9og'`；57 字符压线侥幸过）。括号/加号/空格全部不可用（`(hc-sp)` 直接失败）。起行前先数长度，超 56 先缩（缩名入 description）。
- **后缀用连字符自解释**（`-hcsp`、`-th1024`），括号含义写行 `description`；对话/记录引用可用「行 97（hc-sp）」形式。
- 容器名形如 `<行名>-<hash>-run-0`——`docker ps | grep` 用行名核心段，别按完整行名匹配（hash 段每次重建都变）。
- **测速备注规范 v3**：`<模型文件全名> 行N 变量 并发 kv=<dtype> img=<镜像短名> pool=<KV池tokens> ctx=<上下文tokens>`（例 `Qwen4-35B-A3B-FP8 行98 a2a 4c kv=fp8e4m3 img=r20hc pool=1229148 ctx=1048576`）——模型名指**模型文件**（非行名）；面板导出文件名的 notes 段会截 60 字符、但 CSV 内容里的备注是全文。面板备注随截图/导出 CSV/历史记录走，是事后对账的唯一标签，必须自含配置要素。

## 九、面板托管测速链路（UI 代跑）

- 面板 tab（如 `?page=tests`）内嵌测速 iframe（`#benchFrame-speedtest`）；控件在 same-origin iframe 里，需经 `contentDocument` 直接读写（合成点击可能不生效，用 `el.click()` 原生触发）。
- **先读后改**：切行后面板自动适配 `apiUrl`（含轮换端口），但 **`modelName` 不自动更**——残留旧行名会对不存在的模型名发请求（404 空跑，表现为"测了没数据"）。
- **引擎切换会清空结果区**：面板只渲染当前引擎的结果，**切行前必须先把表格转录/截图**。
- 截图：视口截图可靠；iframe 内 `table.scrollIntoView()` 后截视口可拿表格；「撑高 iframe+fullPage」受主容器高度限制不可靠。无头环境（in-app SDK）**没有下载管理**——面板 CSV 导出拿不到，表格转录进读数 md。
- 长档预填期引擎 10s 统计日志断流属已知现象（见 `perf-measurement.md §二之一`），别当挂死杀进程。
- **停旧行/起新行会换 panel sidecar ⇒ 旧页面 token 失效**：测速报 `WebSocket connection failed. Make sure the Python backend is running.`（面板走 `ws://<host>:1615/bench-app/speedtest`）——**刷新工作台页（reload）重取会话即恢复**，不用重启容器。判据：`GET /bench-app/speedtest` 返 401＝端点活着（auth 保护），只说明页面 token 旧。
- **换 sidecar 后的首轮测速先试一档**：刷新后点开测等首档出数（或日志见 POST 200）确认 WS 通，再跑全九档——避免「全失败才发现」浪费轮次。
- **FI autotune 缓存战术可单因子 A/B（12-15 实战 +0.8%）**：缓存 `…/flashinfer-autotune/<digest>/pcie_ipc_allreduce_tp_<ranks>.json`，M=1 条目 `[variant,blocks,threads]` 直接换（备份 `.bak`），起行日志须见 `[Autotuner]: Loaded 6 configs from …`＋Saved 后战术保持；端到端兑现≈台架差 1/3（M=1 AR 有流水重叠）。

## 十、薄层镜像与版本卡增补（2026-12-15 r20hc 实战）

- **薄层必须继承 base 的默认用户**：在 `FROM <rNN>` 薄层里写 `USER vllm` 会炸面板 sidecar——`PermissionError: /var/lib/gpustack/panel/panel.log`（r19 默认 root 可写；当时面板与引擎同容器——**2026-12-26 起独立面板容器** `sm75-panel:v2/v3`，此教训仍适用于旧同容器形态）。容器一炸实例 state=error、exit 1。
- 补丁脚本形制：anchor 字符串逐处 `count==1` 断言＋marker 计数校验＋内置 `py_compile`；**先在容器 /tmp 副本 dry-run**（复制成 `<tmp>/vllm/models/…` 结构，脚本跑通＋diff 审变化面）再进 `RUN`。
- 镜像内验证**不要 `docker run … python3 -c "import vllm"`**（无 GPU 时 device 推断失败 `Failed to infer device type`）——改用 `find /usr/local/lib -path "*<模块>.py"` 定位文件后 `grep -c <marker>`＋`python3 -m py_compile <file>`（root 下 pycache 不可写时用 `PYTHONDONTWRITEBYTECODE=1`）。
- **版本卡新增**（不动旧卡）：`GET /v2/inference-backends/1` → deepcopy 现役键的 `version_configs[键]` 改 `image_name` → 新键加入 → `PUT` 整表 → 回读断言新键值＋**其余键零漂移**（`changed=[k for k in vc if vc[k]!=回读[k]]` 必须空）。模型行 `backend_version` 引用新键即可；旧键留给回退。

## 十一、GPUStack API 操作图谱（实战技巧，2026-12-15 累积）

> 凭据：Basic auth 从本机自备的凭据文件读取（键 username/password）；凭据值不入对话、不写入任何文档。Base 为 GPUStack 服务地址，运行时从目标环境实读（例 `http://<GPUSTACK_HOST>:8180`）。

### 11.1 行启停（最常用、坑最多）
- **启停只走 `PUT /v2/models/{id}`**（PATCH 返 405）。body 为整行 GET 回读的白名单字段（name/source/…/env/args），`replicas` 0/1。schema 强制 `name`＋`source`；`source=model_scope` 还需 `model_scope_model_id`。
- **坑：** 行上有 `run_command`/`image_name` 且 backend 非 custom 时，任何 PUT 会把这两格清空。用 backend_version 键的行无此问题。
- **error 实例重建必须 replicas 0（等实例消失）→1**：error 实例的 restart 用**冻结的旧规格**（旧行名/旧镜像），改完名字/镜像直接新起不会生效。
- 停行后**实例记录被删**（GET instances 空）；容器与 serve 档案（worker 容器内 `/var/lib/gpustack/log/serve/`）随后被清——**证据必须停行前抓**。
- 端口逐次轮换（40000/40001 交替出现），起行后读实例 `port` 字段，不写死。

### 11.2 建行
- 字段名注意：**`backend_parameters`**（不是 args）＋`cluster_id`（int）＋`meta.max_model_len`＋`extended_kv_cache` 等；参考宿主 `~/sm75-gpustack-engine/create_dcp_tune_row.py`（DRY→POST→GET 回读断言三连）。
- `image_name` 与 `backend_version` **互斥**（同带 400）；单变量实验只带 backend_version。
- **行名 ≤56 字符**（Docker label 63 减去容器 hash 后缀 7；59 实测炸 `Invalid label value`）。

### 11.3 路由（对外固定模型名）——切行必管
- 对外服务名＝**路由组名**（现 `Qwen4-35B-A3B-FP8`，id=14，weighted LB）；客户端永远用这个名字，后端行换了它不用改。
- 读：`GET /v2/model-routes`（全量）＋`GET /v2/model-routes/{id}`（含 lb_mode/targets 计数）；**targets 明细 `GET /v2/model-route-targets?model_route_id={id}`**（返回 weight/model_id/state：active/unavailable）。
- **标准切换流程：建行（replicas=0）→ 立即加路由 target（weight=100）→ 起行 → 判 ready 后流量按权重自动进新行 → 判定后：胜=旧行权重归 0/fallback 留档，负=停新行流量自动回旧 fallback。**
- 语义：`weight>0` 的目标 ready 才接流；`weight=0`＋fallback_status_codes 的作回退。全目标 unavailable ⇒ 对外 4xx/5xx。
- **★建 target 端点：`POST /v2/model-routes/{id}/add-targets`——语义是「整表替换」不是追加（2026-12-15 实测炸坑）**：只传新增 target 会把其余既有 target 全部删掉（实测路由一度只剩 1 个，约 1 分钟）。**正确用法：先 `GET /v2/model-route-targets?model_route_id={<id>}` 全量快照 → 合并新 target → POST 全量表 → 立即回读断言 target 数=n+1 且旧 target 权重/fallback 原样**。恢复法同（整表回灌）。
- 路由 target 字段形制（实证）：model_id、weight（0=纯 fallback；>0=参与加权）、fallback_status_codes=["5xx","4xx"]（仅 fallback target）、name（route_name-8hex 自动）。

### 11.4 实例与日志
- 查实例：`GET /v2/model-instances?model_id={id}`（停行后为空）。
- 日志 API：`GET /v2/model-instances/{iid}/logs?tail=N`；**崩溃轮用 `&previous=true`**。API 404/401 时兜底 SSH `docker logs <实例名>-run-0`（停行即清、先抓）。
- 引擎 metrics：`GET <port>/metrics`——`kv_cache_size_tokens`（池）、`kv_cache_usage_perc`（可推算 prefill 速度：间隔两探 Δ% × 池 / Δt）。

### 11.5 版本键与导出
- 版本键：GET `/v2/inference-backends/1` 整表 → deepcopy 改 image → PUT 整表 → 回读断言「新键正确＋其余键零漂移」（少写一格=删格）。
- 配置快照：`POST /v2/models/export {"ids":[id]}` 返回 YAML（与 UI「导出 YAML」同源）。

### 11.6 面板联动
- 换行/重启后**先刷新工作台页**（sidecar token 失效 → 测速报 WebSocket connection failed）；重跑首档验证 WS 通再全九档。
