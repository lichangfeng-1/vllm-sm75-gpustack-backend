# deploy-probe.sh —— sm75 探针包部署脚本（sidecar / overlay / check / uninstall）

本目录是探针包「可插入」交付物：把 `probe/`（探针源码＋`p8/` 离线件＋`manifest.json`）挂到原版 vLLM 0.35 或任意 OpenAI 兼容引擎上，不改引擎逻辑、不含面板层。

## 三种接法怎么选

| 接法 | 适用 | P8 | 工作量 |
|---|---|---|---|
| ① 我方三线引擎（镜像内已含探针＋P8） | 发布镜像 / GPUStack 行 | ✅ 镜像内建 | 只配 env |
| ② `deploy-probe.sh sidecar` | 原版 `vllm/vllm-openai:v0.35.0`、任意 OpenAI 兼容引擎 | ❌ 默认降级（`--with-p8 experimental` 可选） | 1 个容器 |
| ③ `deploy-probe.sh overlay` | 可构建镜像的引擎（含原版 vLLM 0.35） | ✅ wrapper 拉起 supervisor＋探针 | 1 次薄构建（MB 级） |

**要 P8 请用 overlay 模式**；sidecar 默认 `--with-p8 off`（帧 `power.state=null`，面板侧应降级提示不误报）。sidecar `--with-p8 experimental` 为实验性：存在与引擎容器/宿主 `nvidia-pstated` 的时钟争用、`libnvidia-api.so.1` 需与宿主驱动版本对齐等风险。

## 模式与示例

```bash
# 1) sidecar 预演（不执行 docker、不写文件）
bash deploy/deploy-probe.sh sidecar --gpus all --network host \
  --engine-url http://127.0.0.1:8000 --engine-model <模型名> \
  --advertise-url http://<GPU机>:8000 \
  --panel-url http://<控制机>:1615/api/engine/v1/report \
  --panel-token-file ./panel-token.txt --engine-id vllm035-gpu --dry-run
# 去掉 --dry-run 实跑；--print-compose / --write-compose <file> 输出 compose 片段

# 2) overlay（原版 vLLM 0.35；输出 tag 已存在 rc=3 不覆盖）
bash deploy/deploy-probe.sh overlay --image vllm/vllm-openai:v0.35.0 \
  --tag vllm-v035-probe-1.1.0 --pstate-gpus 0,1,2,3 --pstate-idle-timeout 1800 \
  --advertise-url http://<GPU机>:8000 --panel-token-file ./panel-token.txt --dry-run

# 3) 校验
bash deploy/deploy-probe.sh check --image vllm-v035-probe-1.1.0
bash deploy/deploy-probe.sh check --container sm75-probe
bash deploy/deploy-probe.sh check --bundle .

# 4) 回退/清理
bash deploy/deploy-probe.sh uninstall --name sm75-probe --clean-workdir --dry-run
bash deploy/deploy-probe.sh uninstall --remove-image vllm-v035-probe-1.1.0
```

## 关键约定

- **凭据**：`--panel-token-file` / `--engine-key-file` 或 env 传入；脚本输出只打 `token=set(len=N)` / `hasKey=true|false`；sidecar 的 `probe.env` 权限 `600`；overlay 不落真实凭据（只生成占位 env 示例）。
- **幂等**：生成文件内容一致 `[SKIP] unchanged`；sidecar 同名容器同参数 `[SKIP] running`，参数不同需 `--recreate`（仅删受管容器）；overlay 目标 tag 已存在早退 `rc=3`；uninstall 重复执行 `[SKIP] not present`。
- **退出码**：`0` 成功；`2` 参数错误；`3` 前置/冲突（docker 不可用/镜像不存在/tag 已存在/manifest 失配）；`4` 执行失败；`5` 部分完成需人工；`check` 失败 `rc=1`。
- **`--dry-run`**：只打印将执行命令与生成内容，不执行 docker、不写文件（含不建 workdir）。
- **`libnvidia-api.so.1`**：宿主驱动专有库，**不随探针包分发**；overlay 自动探测宿主并 COPY（`--nvapi-lib` 显式指定），缺失时 `[WARN]` 不阻断；P8 的 `nvidia-pstated` 依赖其 dlopen。`SM75_NVAPI_AUTO_DETECT=0` 可关闭宿主自动探测（无宿主库环境/单测确定性用，仍可用 `--nvapi-lib` 显式指定）。
- **P8 二进制**：`p8/nvidia-pstated` v1.0.9（sha256 `4bf5b5eba202c65f5955e2981d184b4b4baa833d1d5df36b062445d736d1eda6`，GPL-3.0-only，来源 `https://github.com/sasha0552/nvidia-pstated`）；许可与来源见 `p8/NOTICE` / `p8/nvidia-pstated.NOTICE`，GPL-3.0 全文见 `p8/LICENSE-GPL-3.0.txt`。
- **wrapper**：`deploy/probe-entrypoint.sh`（overlay 与 sidecar 共用）——从 `orig-exec.json` 取原入口并转发；按 args 推导 `SM75_ENGINE_URL/MODEL/KEY`（`--api-key` 提取后从转发参数剥离）；`POWER_MODE=pstate`＋`PSTATE_GPUS` 且未设 `SM75_PSTATE_DISABLE=1`/`SM75_PSTATE_ALREADY_IN_ENTRYPOINT=1` 时后台起 `pstate-supervisor.sh`；`SM75_PANEL_URL` 非空且未设 `SM75_PROBE_DISABLE=1` 时后台起探针；失败只记日志不阻塞原入口。
- **跨机**：`SM75_PANEL_URL=http://<控制机>:1615/api/engine/v1/report`（GPU 机 → 控制机 1615 放行）；`SM75_ENGINE_URL=http://127.0.0.1:<port>` 只作探针内部 `/metrics` 抓取；`SM75_ENGINE_ADVERTISE_URL=http://<GPU机>:<port>` 只写 `model_access.baseUrl`（跨机必填，不得 127.0.0.1）；也可用 `SM75_ENGINE_ADVERTISE_HOST=<GPU机>[:port]`（只换 host，端口沿用 `SM75_ENGINE_URL`）；显式 advertise 非法 → 探针发 `model_access=null`（不回退 127）；`check --container` 对缺失/回环 advertise 给 WARN。跨机 env 示例（GPU 机行 env）：

```sh
SM75_PANEL_URL=http://<控制机>:1615/api/engine/v1/report
SM75_PANEL_TOKEN=<与面板 SM75_PROBE_TOKEN 同值>
SM75_ENGINE_ID=<行名/引擎标识>
SM75_ENGINE_URL=http://127.0.0.1:<engine_port>        # 内部抓取 /metrics（--host 0.0.0.0 由入口映 127.0.0.1）
SM75_ENGINE_ADVERTISE_URL=http://<GPU机>:<port>       # 帧 model_access.baseUrl（面板可达地址）
SM75_ENGINE_MODEL=<模型名>
```
- **manifest**：`manifest.json` 为唯一真相源（`sm75.probe.bundle.v1`）；重生成/校验：`bash deploy/build-manifest.sh`、`bash deploy/build-manifest.sh --check`、`bash deploy/deploy-probe.sh verify-bundle`。

## 限制

- 本脚本不修改防火墙/GPUStack 行/路由；只在输出中给放行与 env 指引。
- 原版 vLLM 0.35 镜像内 `pynvml` 是否存在、entrypoint 精确 argv 由 `docker image inspect` 动态读取，不写死；缺 `pynvml` 时探针 `gpus=[]` 不崩（建议 sidecar 或 overlay 补装）。
- 原版 vLLM 0.35 实测接入尚未完成；本目录测试为 mock docker/curl 的 shell 单测（`tests/test_deploy_probe.sh`）。

## 测试

```bash
bash tests/test_p8_supervisor.sh        # 20 项（mock；T1–T7，r6c 增 T7 curl 不可用→python3 ready）
python -I tests/smoke_test.py           # 既有 26 项
python -I tests/test_probe_commands.py  # 既有 18 项
python -I tests/test_probe_p2p.py       # 既有 24 项
python -I tests/test_probe_model_access.py  # 既有 62 项
bash tests/test_deploy_probe.sh         # 223 项（本目录部署脚本＋P8 打包＋manifest＋wrapper 单测）
```
