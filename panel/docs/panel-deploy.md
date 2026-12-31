# 独立面板栈与探针部署手册（sm75-panel × sm75-engine-probe）

本手册面向「把 SM75 独立面板栈（`panel/`）与引擎探针（`panel/probe/`）部署起来」的读者，按可照做的顺序组织：前提 → 镜像与编排 → `.env` → 探针薄层 → 首启验证 → 接入引擎 → 常见问题 → 升级与回退 → 参数对拍表。所有参数与命令均取自仓内现有文件（出处见 §九）；与 [README-stack.md](../README-stack.md)（栈细节与生产差异）和 [probe/README.md](../probe/README.md)（帧字段协议）配套使用。

## 一、前提与物料获取（不随仓件与已随仓件）

本仓是**纯源码交付**：`panel/` 只含编排、配置样例与面板/探针源码；面板镜像与引擎离线大件不在仓内，需按表中方式获取（面板镜像可零构建 `docker load`，路线 B1；从零开始的分步教程见 [panel/docs/panel-deploy-from-zero.md](panel-deploy-from-zero.md)）；表中同时列明已随仓的小件：

| 件 / 物料 | 说明 | 放置/获取 |
|---|---|---|
| 面板镜像 `sm75-panel:v58`（compose 默认 tag） | 现行面板镜像 `sm75-panel:v58`（`sha256:00c5d75364e4…`，14 层；参考 Size 4,992,705,471 B，Docker 29 的 containerd 镜像存储可能报压缩后的 Size，以 Id 为准）；compose 与 `.env.stack.example` 默认值已同步 `v58` | Release `panel-v58` 分卷 `docker load`（`panel/scripts/load-panel-image-v1.sh`，零构建，路线 B1）；或按仓根 [README](../../README.md) 路线 B2 自建；或本地已有 |
| 搜索栈 6 镜像（搜索包） | 4 个自建镜像 `sm75-firecrawl:v2.11.987-f9f78be`、`sm75-firecrawl-playwright:2.0-20261225`、`sm75-firecrawl-nuq-postgres:17`、`sm75-searxng:2026.12.26-34c1913-cnfix1` ＋基础镜像 `redis:alpine`、`rabbitmq:3-management`（合称搜索栈 6 镜像） | Release `panel-v58` 搜索包 `sm75-search-stack-v58.tar.gz.part-aa` 经 `panel/scripts/load-search-stack-v1.sh` 一键载入；或预先 `docker load`；或备齐 `./vendor/{firecrawl,searxng}` 源树 |
| BenchLocal 3 验证器镜像（约 4.1 GB） | `sm75-bench:20261228-v1`（可用 `SM75_BENCH_IMAGE` 覆盖），非公开 registry，不随 Release 提供 | `docker pull` 或 `docker save`/`docker load`；未载入时先只起其余 7 个服务 |
| 探针薄层镜像（RT 线） | `vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB；探针 `v1.1.0-r6c`） | 从 Release 资产/镜像仓库获取，或按 `probe/deploy/README.md` 叠加探针包 |
| 面板构建备用件 | `vendor/{lo26,ipsenav}` 与 `harness` 由 Release `panel-v58` 资产经 `panel/scripts/prefetch-panel-assets-v1.sh` 备齐；`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓（见 `panel/vendor/README.md` 与 `README-stack.md`） | 构建面板镜像（路线 B2）前执行 prefetch 脚本 |
| 离线构建件 | `duckdb`/`pnpm`/`node` 已随仓；`harness` 走 `panel-v58` 资产（改名放置，见 `vendor/README.md`） | `panel/scripts/prefetch-panel-assets-v1.sh` 自动处理，或手工按 `vendor/README.md` 放置并 `sha256sum -c --ignore-missing SHA256SUMS` |

环境要求：Docker 29.x 与 `docker compose` 插件；浏览器可达面板端口（默认 `1615`）；路线 B2 的 prefetch 脚本解包 `.tar.zst` 资产需 `zstd`（缺失时以 `missing=zstd` 退出 2）；宿主驱动与 P8 链配套件版本对齐（见 §七）。

## 二、镜像与编排

`panel/docker-compose.stack.yml` 用一个 compose 项目 `sm75-stack` 编排 **10 个容器**（无 Nginx，面板主端口对外）：

| 服务 | 默认镜像 | 宿主端口 | 角色 |
|---|---|---|---|
| `sm75-panel` | `sm75-panel:v58` | `${SM75_PANEL_PORT:-1615}` → 1615 | 面板/工作台（主对外服务；`security_opt: seccomp=unconfined`） |
| `firecrawl-api` | `sm75-firecrawl:v2.11.987-f9f78be` | `${FIRECRAWL_HOSTIP:-127.0.0.1}:${FIRECRAWL_HOSTPORT:-3002}`（默认仅回环） | Firecrawl API（搜索/抓取/爬取/映射） |
| `firecrawl-playwright` | `sm75-firecrawl-playwright:2.0-20261225` | 仅内网 expose 3000 | 浏览器抓取微服务 |
| `firecrawl-redis` | `redis:alpine` | 仅内网 expose 6379 | 缓存/限速/队列状态 |
| `firecrawl-rabbitmq` | `rabbitmq:3-management` | 仅内网 expose 5672 | 任务队列 |
| `firecrawl-postgres` | `sm75-firecrawl-nuq-postgres:17` | 仅内网 expose 5432 | 队列/任务状态库（PG17 + pg_cron + nuq） |
| `searxng` | `sm75-searxng:2026.12.26-34c1913-cnfix1` | 仅内网 expose 8080 | 搜索后端（仅服务 `firecrawl-api`；含三引擎补丁） |
| `sm75-bench-bugfind` | `${SM75_BENCH_IMAGE:-sm75-bench:20261228-v1}` | 仅内网 expose 4200 | BenchLocal 验证器：BugFind-15 |
| `sm75-bench-cli` | 同上（共享 4.1 GB 镜像） | 仅内网 expose 4200 | BenchLocal 验证器：CLI-40 |
| `sm75-bench-hermes` | 同上（共享 4.1 GB 镜像） | 仅内网 expose 4200 | BenchLocal 验证器：HermesAgent-20 |

网络与卷：

- `sm75-net`：项目私有 bridge。
- `bench-net`：external 网络，默认名 `sm75-bench-verifiers`（`SM75_BENCH_NETWORK` 可改），**须预先创建**且子网为 `172.30.4.0/24`；`sm75-panel` 取静态 IP `${SM75_PANEL_BENCH_IP:-172.30.4.5}` 并带别名 `sm75-panel-v1`（兼容旧容器名 DNS），3 个 bench 服务各带 `sm75-bench-<x>` 别名。
- 命名卷（前缀 `sm75-stack_`）：`sm75-panel-data`（`/var/lib/gpustack/panel`）、`sm75-panel-dsh-data`（`/dsh`）、`sm75-panel-legacy-workspace`、`firecrawl-redis-data`、`firecrawl-rabbitmq-data`、`firecrawl-postgres-data`、`searxng-cache`。
- `sm75-panel` 以 `seccomp=unconfined` 运行（内置浏览器组件需要非默认 seccomp）；该容器带 `depends_on: firecrawl-api (service_healthy)` 与健康检查 `curl -fsS http://127.0.0.1:1615/`（`interval: 15s`、`start_period: 10s`）。

一键起步（推荐用统一部署脚本；在**仓库根目录**执行）：

```bash
bash panel/scripts/deploy-panel-stack-v1.sh              # 生成 .env＋4 必填密钥＋提示填 SEARXNG_CONTACT_URL＋建网络＋默认 panel+search（7 容器）up（加 --with-bench 为全栈 10 容器）＋健康检查
bash panel/scripts/deploy-panel-stack-v1.sh --panel-only # 只启动面板（--no-deps；仅需面板镜像）
bash panel/scripts/deploy-panel-stack-v1.sh --dry-run    # 只打印计划/校验，不写文件、不建网络、不 up
bash panel/scripts/deploy-panel-stack-v1.sh --no-up      # 只准备 .env（不建网络、不启动容器）
bash panel/scripts/deploy-panel-stack-v1.sh --non-interactive --skip-contact-url  # 非交互且显式跳过 contact_url（三引擎不可用）
```

部署脚本为**组件化**：默认交互菜单推荐 `panel+search`（7 容器）——需面板镜像（路线 B1 预构建 v58；或路线 B2 本地自建 `sm75-panel:v54-src` 并在 `.env` 设 `SM75_PANEL_IMAGE`）＋搜索栈 6 镜像（Release `panel-v58` 搜索包，`panel/scripts/load-search-stack-v1.sh` 载入）；**仅起面板**用 `--panel-only`（1 容器，`--no-deps`，只需面板镜像）；**加 BenchLocal** 用 `--with-bench`（另需 bench 验证器镜像 `sm75-bench:20261228-v1`，约 4.1 GB，非公开 registry）。缺镜像时脚本先列缺件＋获取方式并退出 3（不写 `.env`、不起容器）。脚本自动写 4 项随机密钥（不回显），并在选中 `search` 时提示 `SEARXNG_CONTACT_URL`（仅面板时不要求）；支持 `--dry-run`/`--no-up`/`--non-interactive`/`--skip-contact-url`/`--env-file`/`--list-components`。**未选 `search` 时**（`--panel-only` 或 `--components panel,bench` 等）脚本对选中服务统一加 `--no-deps`（不连带拉起搜索栈）；含 `search` 时按显式服务列表 up。

```bash
# 1) 建 external 共享网络（须容纳默认静态 IP 172.30.4.5）
docker network create --subnet 172.30.4.0/24 sm75-bench-verifiers 2>/dev/null || true

# 2) 准备 .env 并填写必填项（见 §三；另填 SEARXNG_CONTACT_URL=mailto:you@example.com）
cp .env.stack.example .env

# 3) 面板镜像：已用 ../scripts/load-panel-image-v1.sh 从 Release 分卷零构建 load（或路线 B2 自建本地镜像 sm75-panel:v54-src 并在 .env 设 SM75_PANEL_IMAGE=sm75-panel:v54-src；v58 走 B1）/本地已有
#    搜索栈 6 镜像（搜索包：4 个自建镜像＋redis:alpine/rabbitmq:3-management 基础镜像）须先 docker load（或备齐 ./vendor/{firecrawl,searxng} 源树并去掉 --no-build）
docker compose -f docker-compose.stack.yml up -d --no-build --pull never
# 或仅起面板（--no-deps：不拉起 firecrawl-api 等搜索栈依赖；未载入搜索栈镜像时 Firecrawl/SearXNG 相关功能不可用）：
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel

# 4) 查看状态与健康
docker compose -f docker-compose.stack.yml ps
```

面板地址：`http://<宿主机>:${SM75_PANEL_PORT:-1615}/`（默认 1615）。若目标机未载入 4.1 GB bench 镜像，可先只起 7 个服务（`sm75-panel firecrawl-api firecrawl-playwright firecrawl-redis firecrawl-rabbitmq firecrawl-postgres searxng`），待镜像 `docker load` 后再 `up -d` 三个 `sm75-bench-*`。

零副作用配置校验：

```bash
cp .env.stack.example .env.test   # 仅本地校验；填任意明显假值
docker compose -f docker-compose.stack.yml --env-file .env.test config --services | sort
# 期望恰 10 行：firecrawl-api / firecrawl-playwright / firecrawl-postgres /
#              firecrawl-rabbitmq / firecrawl-redis / searxng / sm75-bench-bugfind /
#              sm75-bench-cli / sm75-bench-hermes / sm75-panel
```

## 三、`.env` 必填项（从 `.env.stack.example` 复制）

真实 `.env` 不要提交入库（`.gitignore` 已忽略，仅留 `.env.stack.example` 例外）。四项必填由 compose 以 `${VAR:?...}` 在解析期强制，缺项即报错：

| 变量 | 必填 | 生成/取值 | 作用 |
|---|---|---|---|
| `FIRECRAWL_POSTGRES_PASSWORD` | 是 | `openssl rand -hex 16` | Firecrawl Postgres 密码 |
| `SEARXNG_SECRET` | 是 | `openssl rand -hex 24` | SearXNG 运行期 secret（覆盖配置文件占位） |
| `SM75_PROBE_TOKEN` | 是 | `openssl rand -hex 24` | 面板侧探针上报 Bearer token；与引擎行 env `SM75_PANEL_TOKEN` 同值 |
| `SM75_BENCH_VERIFIER_KEY` | 是 | `openssl rand -hex 24`（≥32 字符） | 面板与 3 个 `sm75-bench-*` 容器共享的验证器密钥（不是模型 API Key） |
| `SEARXNG_CONTACT_URL` | 强烈建议（不强制） | `mailto:you@example.com` 或 `https://example.com/contact`（真实联系邮箱/URL，公开展示） | Wikipedia/Wikidata/OpenStreetMap 强烈建议；留空可启动但三引擎注册失败（部署脚本会提示填写） |

常用可选/可覆盖项（样例中均有注释）：

| 变量 | 默认 | 作用 |
|---|---|---|
| `SM75_PANEL_IMAGE` | `sm75-panel:v58`（样例行） | 面板镜像 tag（默认 `v58`；升级/回退时改此值） |
| `SM75_PANEL_PORT` | `1615` | 面板宿主端口 → 容器 1615 |
| `SM75_PANEL_DATA` / `SM75_PANEL_DSH_DATA` / `SM75_PANEL_LEGACY_WORKSPACE` | 项目私有命名卷 | 面板数据、DSH 数据（`/dsh`）、旧 DSH 工作区兼容位；可改宿主 bind 路径 |
| `SM75_EXTENSIONS` | `sql,speedtest`（compose 默认；要 BenchLocal 再加 `benchlocal`） | 首启启用扩展（默认 `sql,speedtest`；全开示例 `sql,speedtest,benchlocal`，需先备 bench 镜像） |
| `SM75_BENCH_IMAGE` | `sm75-bench:20261228-v1` | BenchLocal 3 验证器镜像 |
| `SM75_BENCH_VERIFIERS` / `SM75_BENCH_PROXY_BASE` | 3 个 compose 服务名 / `http://sm75-panel:1615/benchlocal-inference/v1` | 验证器 URL 映射与回连代理前缀（JSON） |
| `FIRECRAWL_HOSTIP` / `FIRECRAWL_HOSTPORT` | `127.0.0.1` / `3002` | Firecrawl API 宿主发布；默认仅回环，供 DSH 插件直连时按需打开 |
| `FIRECRAWL_URL` / `SEARXNG_ENDPOINT` | 栈内服务名 | 指向外部 Firecrawl / SearXNG 时覆盖（回退/外部署） |
| `SM75_ENGINE_ID` / `SM75_ENGINE_RUNTIME` / `SM75_ENGINE_URL` / `SM75_ENGINE_MODEL` / `SM75_ENGINE_KEY` | 空 | 面板回源引擎的默认接入（可留空由行 env 填） |
| `MINERU_URL` / `MINERU_API_KEY` | 空 | 文档解析服务（按需） |
| `SM75_ENGINE_ARGS` / `SM75_ENGINE_MODEL_PATH` / `SM75_DEFAULT_PROFILE` / `SM75_SINGLE_CONTAINER` / `SM75_TRUSTED_PROXIES` / `SM75_PANEL_VERSION`（＋`SM75_DISABLE_BROWSER`） | `SM75_PANEL_VERSION=v58`、`SM75_SINGLE_CONTAINER=0`，其余空（不启用）；`SM75_DISABLE_BROWSER` 默认空 | 面板引擎/运维透传 6 键（默认仅版本徽标与独立面板形态两项有值） |
| `SM75_BENCH_NETWORK` / `SM75_PANEL_BENCH_IP` | `sm75-bench-verifiers` / `172.30.4.5` | external bench 网络名与面板静态 IP（须落在该子网） |
| `SEARXNG_CONFIG_DIR` | `./searxng` | SearXNG 配置目录挂载 |
| 镜像覆盖（注释项） | 各镜像默认值 | `SM75_FIRECRAWL_IMAGE`、`SM75_PLAYWRIGHT_IMAGE`、`SM75_NUQ_POSTGRES_IMAGE`、`SM75_SEARXNG_IMAGE`、`REDIS_IMAGE`、`RABBITMQ_IMAGE` |

> 生产拓扑差异（bind 卷、Firecrawl 宿主发布、`SM75_ENGINE_*` 透传等）见 `README-stack.md`「生产部署差异」节；通用部署保持样例默认即可。

## 四、探针薄层部署

探针（`panel/probe/`，版本 `v1.1.0-r6c`）三线共用（SM75 定制链 / Pure-RT / fastllm 历史线；fastllm 已归档，可选：整仓 sm75/ 目录的 fl 文档），面板监测数据全部经探针上报，面板不直连引擎取指标。三种接法：

| 接法 | 适用 | P8 | 用法 |
|---|---|---|---|
| ① 镜像内已含探针（我方三线发布镜像，如 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`） | GPUStack 模型行 | 镜像内建 | 只配行 env（见下） |
| ② `deploy-probe.sh sidecar` | 原版 `vllm/vllm-openai:v0.35.0`、任意 OpenAI 兼容引擎 | 默认降级（`--with-p8 off`）；`--with-p8 experimental` 可选 | 1 个容器 |
| ③ `deploy-probe.sh overlay` | 可构建镜像的引擎 | wrapper 拉起 supervisor＋探针 | 1 次薄构建（MB 级） |

脚本子命令：`sidecar`／`overlay`／`check`／`uninstall`／`verify-bundle`；常用选项：`--dry-run`（只打印不执行）、`--panel-url`、`--panel-token-file`、`--engine-id`、`--engine-url`、`--advertise-url`、`--engine-model`、`--engine-key-file`、`--engine-runtime`、`--pstate-gpus/--pstate-high/--pstate-low/--pstate-idle-timeout`、`--nvapi-lib`、`--workdir`、`--probe-dir`、`--print-compose`/`--write-compose`、`--recreate`、`--force`。退出码：`0` 成功；`2` 参数错误；`3` 前置/冲突；`4` 执行失败；`5` 部分完成；`check` 失败 `1`。凭据只从 `--panel-token-file` / `--engine-key-file` 或 env 读，输出只打 `token=set(len=N)` / `hasKey=true|false`。

```bash
cd panel/probe

# sidecar 预演（不执行 docker、不写文件）
bash deploy/deploy-probe.sh sidecar --gpus all --network host \
  --engine-url http://127.0.0.1:8000 --engine-model <模型名> \
  --advertise-url http://<GPU机>:8000 \
  --panel-url http://<控制机>:1615/api/engine/v1/report \
  --panel-token-file ./panel-token.txt --engine-id vllm035-gpu --dry-run
# 去掉 --dry-run 实跑；--print-compose / --write-compose <file> 输出 compose 片段

# overlay（目标 tag 已存在 rc=3 不覆盖）
bash deploy/deploy-probe.sh overlay --image vllm/vllm-openai:v0.35.0 \
  --tag vllm-v035-probe-1.1.0 --pstate-gpus 0,1,2,3 --pstate-idle-timeout 1800 \
  --advertise-url http://<GPU机>:8000 --panel-token-file ./panel-token.txt --dry-run

# 校验 / 回退
bash deploy/deploy-probe.sh check --image vllm-v035-probe-1.1.0
bash deploy/deploy-probe.sh check --container sm75-probe
bash deploy/deploy-probe.sh check --bundle .
bash deploy/deploy-probe.sh verify-bundle --bundle .
bash deploy/deploy-probe.sh uninstall --name sm75-probe --clean-workdir --dry-run
bash deploy/deploy-probe.sh uninstall --remove-image vllm-v035-probe-1.1.0
```

**引擎行/容器 env（探针侧）**：

| 变量 | 默认 | 说明 |
|---|---|---|
| `SM75_PANEL_URL` | 无 | 上报地址；**未设置＝dry-run**（帧打印 stdout、不 POST，进程不崩）；跨机=`http://<控制机>:1615/api/engine/v1/report` |
| `SM75_PANEL_TOKEN` | 空 | Bearer；与面板 `SM75_PROBE_TOKEN` 同值 |
| `SM75_ENGINE_ID` | `unknown` | 模型行/引擎标识 |
| `SM75_ENGINE_RUNTIME` | 空＝自动探测 | `sm75/rt/fl`；按 `/metrics` 含 `fastllm_`→fl、`sm75_rt_`→rt、否则 sm75 |
| `SM75_ENGINE_URL` | `http://127.0.0.1:8000` | **内部抓取**地址（只用于 `/metrics` 抓取）；`--host 0.0.0.0` 由入口脚本映 127.0.0.1 |
| `SM75_ENGINE_ADVERTISE_URL` | 无 | 跨机对外地址，**只覆盖帧 `model_access.baseUrl`**；优先级最高；显式但非法 → `model_access=null`（不回退 127） |
| `SM75_ENGINE_ADVERTISE_HOST` | 无 | 只替换 host（`host` 或 `host:port`；端口/scheme 沿用 `SM75_ENGINE_URL`）；`ADVERTISE_URL` 优先 |
| `SM75_ENGINE_MODEL` | 空 | 模型接入上报优先模型名（回退 `/metrics` 模型名 → `SM75_ENGINE_ID`） |
| `SM75_ENGINE_KEY` | 空 | 引擎 Bearer key；帧内只上报 `hasKey` 布尔，不含值 |
| `SM75_PROBE_MODEL_ACCESS` | 1 | 帧 `model_access` 开关；`0` 发 `null` |
| `SM75_PROBE_INTERVAL_S` | 2 | 上报间隔，钳制 **[0.5, 4] s**（`r6c` 起下限 0.5；默认 2；非法→2，越界钳制并写日志） |
| `SM75_PROBE_P2P` | 1 | 启动采一次 P2P 能力矩阵＋topology 并缓存随帧上报；`0` 关闭（`p2p:[]`/`topology:{}`） |
| `SM75_PROBE_P8_CMD_FILE` | `/tmp/pstate-command.json` | 实接模式命令下发目标文件（与 supervisor `PSTATE_CMD_FILE` 同路径） |
| `SM75_PROBE_PSTATE_STATE_FILE` | `/tmp/pstate-state.json` | 实接模式 power 段读取的状态文件（与 supervisor `PSTATE_STATE_FILE` 同路径） |
| `SM75_PROBE_P8_STUB` | 0 | `=1` 回退旧桩（写 CMD_LOG＋power 段 util 近似） |
| `SM75_PROBE_DISABLE` | 未置 | `=1` 时 wrapper 不后台拉探针 |
| `SM75_PSTATE_DISABLE` | 未置 | `=1` 时不拉容器内 P8 降档守护（回退开关） |

**P8 降档链（容器内 supervisor，`probe/pstate-supervisor.sh`）**：

| 变量 | 默认 | 说明 |
|---|---|---|
| `POWER_MODE` | — | 置 `pstate` 时 wrapper/entrypoint 后台拉起 supervisor |
| `PSTATE_GPUS` | `0,1,2,3` | 受管 GPU 列表（也作帧 `gpu_ids` 行标记源） |
| `PSTATE_HIGH` / `PSTATE_LOW` | `16` / `8` | 高性能与 P8 降档的 `-psl` 值 |
| `PSTATE_IDLE_TIMEOUT` | `1800` | 空闲降档超时秒（`set_idle_timeout` 运行期可改 30–86400） |
| `PSTATE_UTIL` / `PSTATE_CONFIRM` / `PSTATE_POLL` | `5` / `60` / `5` | 负载阈值（%）、确认时长、轮询间隔（秒） |
| `PSTATE_METRICS_URL` | `http://127.0.0.1:8000/metrics` | 读引擎 `/metrics` 判活跃；`r6c` 起优先 `python3 urllib`，无 python3 才回退 `curl`（容器无 curl 也能置 ready） |
| `PSTATE_CMD_FILE` / `PSTATE_STATE_FILE` / `PSTATE_PID_FILE` | `/tmp/pstate-command.json` / `/tmp/pstate-state.json` / `/tmp/pstate-supervisor.pid` | 与探针共享的命令/状态文件路径 |

- P8 二进制 `probe/p8/nvidia-pstated`（v1.0.9，GPL-3.0-only，sha256 `4bf5b5eb…`）依赖宿主专有库 `libnvidia-api.so.1`（须与宿主驱动版本对齐，不随探针包分发；overlay 自动探测宿主并 COPY，可用 `--nvapi-lib` 指定，`SM75_NVAPI_AUTO_DETECT=0` 关闭探测）。许可与来源见 `probe/p8/NOTICE` 与 `probe/p8/nvidia-pstated.NOTICE`。
- manifest：`probe/manifest.json` 为唯一真相源（`sm75.probe.bundle.v1`，`package_version=1.1.0-r6c`）；重生成/校验：`bash deploy/build-manifest.sh`、`bash deploy/build-manifest.sh --check`、`bash deploy/deploy-probe.sh verify-bundle --bundle .`。

## 五、首次启动验证

> 工作目录：第 1 项在 `panel/`；第 5、6 项在 `panel/probe/`（与 §四 首行 `cd panel/probe` 同 cwd）。

1. **容器与健康检查**：`docker compose -f docker-compose.stack.yml ps` 应为默认 `panel+search` 7 个服务（加 bench 后 10 个）处于 `running`/`healthy`；健康检查口径：面板 `GET /`、`firecrawl-api` `GET /`、`firecrawl-playwright` `GET /health`、`firecrawl-redis` `redis-cli ping`、`firecrawl-rabbitmq` `rabbitmq-diagnostics -q check_running`、`firecrawl-postgres` `pg_isready`、`searxng` `GET /healthz`、`sm75-bench-*` `GET http://127.0.0.1:4200/health`。
2. **面板可达**：`curl -fsS http://127.0.0.1:1615/` 返回页面 HTML；浏览器打开 `http://<宿主机>:1615/`。
3. **登录/访问密钥**：首次进入按页面提示完成访问密钥设置与登录；登录后刷新页面会话保持（管理端会话由面板自身管理）。
4. **探针帧**：引擎行启动探针后，面板监控页顶部 KPI 条出现主机指标（CPU 型号/频率/使用率、负载、内存、swap、uptime、温度、主机名、网络速率、磁盘列表，共 17 键）与 GPU/引擎指标；探针间隔 0.5–4 s 可调，GPU 实时状态按 0.5 s 轮询刷新。
5. **探针自检**（在 `panel/probe/` 下执行）：`bash deploy/deploy-probe.sh check --container <探针容器名>` 输出进程/env 摘要/state 文件/P8 状态且无 WARN；`bash deploy/deploy-probe.sh check --bundle .` 校验 manifest 与逐件 sha。
6. **dry-run 验证**（在 `panel/probe/` 下执行）：未设置 `SM75_PANEL_URL` 时运行 `python3 -I -c "import sys; sys.path.insert(0, '.'); from probe_core import main; sys.exit(main())"` 会向 stdout 每 interval 打印一帧 JSON（schema `sm75.probe.v1`）且不 POST；进程为前台常驻循环，`Ctrl-C` 结束（`-I` 隔离模式不把当前目录加入 `sys.path`，故需显式 `sys.path.insert`，与 `deploy/probe-entrypoint.sh` 同款）。
7. **工作台**：进入面板「工作台」加载内置 DSH 运行时（iframe 顶栏/会话区可见）；搜索与文档解析分别取决于 Firecrawl 插件与 `MINERU_URL` 配置。
8. **BenchLocal（可选）**：`/console-api/benchlocal` 对 `bugfind-15`/`cli-40`/`hermesagent-20` 返回 `ready:true`（`/health` 结果面板侧最多缓存 15 s）。

## 六、接入 RT / SM75 引擎

**Pure-RT 线**（上游 v0.2.1 clean 树，commit `de34a498`）：

- 模型行镜像改为探针薄层镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`（`sha256:886a37e466e6…`，约 2.16 GB；含探针 `v1.1.0-r6c` 与 P8 件）；旧 tag 保留作回退。
- 行 env 至少给：`SM75_PANEL_URL=http://<控制机>:1615/api/engine/v1/report`、`SM75_PANEL_TOKEN=<与面板 SM75_PROBE_TOKEN 同值>`、`SM75_ENGINE_ID=<行名>`、`SM75_ENGINE_URL=http://127.0.0.1:<引擎端口>`、`SM75_ENGINE_ADVERTISE_URL=http://<GPU机>:<端口>`、`SM75_ENGINE_MODEL=<模型名>`；P8 链需 `POWER_MODE=pstate`＋`PSTATE_GPUS=0,…,7`＋`PSTATE_IDLE_TIMEOUT`。完整参数见 rt/README.md。

**SM75 vLLM 主线**：

- 主线面板由引擎 sidecar 随行内嵌或独立面板栈接管（`SM75_PANEL_AUTOSTART=1`、`SM75_CONSOLE_HOST/PORT/ROOT`、`SM75_EXTENSIONS`；`SM75_PANEL_AUTOSTART=0` 关闭）。完整 args/env 逐项表见整仓 sm75/ 目录的 README（可选）。
- 行级 P8 用 `POWER_MODE=pstate`＋`PSTATE_GPUS=0,…,7`＋`PSTATE_IDLE_TIMEOUT=120`；不用面板 P8 置 `SM75_PSTATE_DISABLE=1`（与宿主常驻 pstate 服务二选一）。
- 注册字段见整仓 sm75/ 目录 gpustack 下的后端注册卡（可选）。

**4×T10 兼容路径**：见仓库 `sm75/` 目录的 README 与四卡文档。

## 七、常见问题

| 症状 | 原因 / 处理 |
|---|---|
| 引擎容器无 `curl`，P8 不 ready、手动 P8 下一轮被打回、自动 idle 不触发 | 探针 `r6c` 起 supervisor `metrics_total()` 优先 `python3 urllib`（无 python3 才回退 curl）；确认探针版本 ≥ `v1.1.0-r6c` |
| 间隔设 0.5 s 不生效 | `SM75_PROBE_INTERVAL_S` 钳制 `[0.5,4]`（r6c 起下限 0.5；默认 2）；超出范围会被钳到边界并写日志 |
| 面板/引擎端口混乱（如 40000 ↔ 40001） | 探针内部抓取用 `SM75_ENGINE_URL`（容器内 127.0.0.1 引擎端口），对外地址用 `SM75_ENGINE_ADVERTISE_URL/HOST`（面板可达）；面板端口 `SM75_PANEL_PORT`（默认 1615）。按实际行端口如实填写，勿把内部地址写进 advertise |
| `model_access` 为 `null` | 未显式设置 `SM75_ENGINE_URL`/`ADVERTISE_*`，或显式 advertise 非法（非 http/https、host 缺失、端口非法）；显式非法不回退 127 |
| 探针上报 401/被拒 | 行 env `SM75_PANEL_TOKEN` 与面板 `.env` 的 `SM75_PROBE_TOKEN` 不一致；改后重启对应容器 |
| P8 不生效或与宿主冲突 | 容器内 supervisor 与宿主 `pstate-host` 类服务同写 P-state，二选一（停宿主 unit 或 `SM75_PSTATE_DISABLE=1`）；`libnvidia-api.so.1` 须与宿主驱动版本对齐；`probe/p8/NOTICE` 为 GPL-3.0 声明 |
| 面板容器启动即退/浏览器插件功能异常 | compose 已设 `security_opt: seccomp=unconfined`（内置 Chromium 需要）；确认未被覆盖 |
| `docker compose up` 报搜索栈镜像缺失 | 搜索栈 6 镜像（搜索包：4 个自建镜像＋`redis:alpine`/`rabbitmq:3-management`）未载入：先 `bash panel/scripts/load-search-stack-v1.sh`（或备齐 `./vendor/{firecrawl,searxng}` 源树并去掉 `--no-build`） |
| 宿主机 3002 端口被占用（如已有 ai-search/firecrawl） | 部署脚本起服前会做端口占用预检并打印 `WARN_PORT_BUSY port=3002 key=FIRECRAWL_HOSTPORT`；改 `.env` 的 `FIRECRAWL_HOSTPORT=23002`（或其它空闲端口）后重跑；面板端口冲突改 `SM75_PANEL_PORT`。Firecrawl 默认仅回环发布 `127.0.0.1:3002` |
| `load-search-stack-v1.sh` 打印 `WARN_SEARCH_TAG_CONFLICT tag=redis:alpine …` | 搜索包含通用 tag `redis:alpine`/`rabbitmq:3-management`；加载后若既有 tag 被改指会打印恢复命令 `docker tag <原Id> redis:alpine`（运行中容器按 Image Id 绑定不受影响；旧镜像仍在盘上）。详见 `docs/panel-deploy-from-zero.md` §四 |
| bench 服务未就绪 | 4.1 GB bench 镜像未载入：先只起 7 个服务，载入后再 `up -d` 三个 `sm75-bench-*`；或 `SM75_BENCH_IMAGE` 指到本地等效镜像 |
| 面板镜像无法构建 | 路线 B2 缺 `vendor/{lo26,ipsenav}` 或 `harness`：先跑 `panel/scripts/prefetch-panel-assets-v1.sh`（`dsh-seed` 与 `vendor/{python,pnpm,node}` 已随仓）；或改用路线 B1 `panel/scripts/load-panel-image-v1.sh` 零构建 |
| SearXNG 挂载目录 `Permission denied` | SearXNG entrypoint 会把挂载的 `./searxng` chown 到 977:977；用 `sudo chown`/`sudo rm` 或改命名卷 |

## 八、升级与回退

```bash
# 升级前备份 .env（不要提交）
cp .env .env.bak-$(date +%Y%m%d-%H%M%S)

# 升级面板镜像：改 .env 的 SM75_PANEL_IMAGE=sm75-panel:<新 tag> 后重建面板容器（--no-deps 只重建面板）
docker compose -f docker-compose.stack.yml up -d --no-deps --no-build --pull never sm75-panel
docker compose -f docker-compose.stack.yml ps

# 回退面板：把 .env 的 SM75_PANEL_IMAGE 改回旧 tag（旧 tag 保留不删）后同样 up -d
```

- 全栈停机/清理：`docker compose -f docker-compose.stack.yml down`（**勿加 `-v`**，会删数据卷；`bench-net` 为 external 不随 down 删除）。
- 探针回退：行镜像 tag 改回旧探针镜像（如 `vllm-sm75-rt:v0.2.1-clean-probe-r6b` 或历史 `v0.2.0.0` 系 tag）并按平台流程重启行；或 `SM75_PROBE_P8_STUB=1` 回退旧桩、`SM75_PSTATE_DISABLE=1` 关 P8。
- SearXNG：旧 tag `sm75-searxng:2026.12.26-34c1913` 保留作回退面（未打三引擎补丁）。
- 面板扩展/插件数据在 `SM75_PANEL_DATA` 卷内，升级不删卷；DSH 数据在 `SM75_PANEL_DSH_DATA` 卷。
- 面板镜像可直接从 Release `panel-v58` 分卷 `docker load`（`panel/scripts/load-panel-image-v1.sh`，零构建）；自建见路线 B2（`panel/scripts/prefetch-panel-assets-v1.sh` + `docker build`，产物本地标签 `sm75-panel:v54-src`——公开源树基线，勿占用 `sm75-panel:v58`；见 README）。

## 九、参数对拍表（参数 → 出处文件:行）

| 参数 / 命令 | 出处（仓内相对路径:行；行号按本文件所在提交实算） |
|---|---|
| 10 容器列表 / 项目名 `sm75-stack` | `panel/README-stack.md:79-94`；`panel/docker-compose.stack.yml:14` |
| `SM75_PANEL_IMAGE`（默认 `sm75-panel:v58`） | `panel/.env.stack.example:9`；`panel/docker-compose.stack.yml:81` |
| `SM75_PANEL_PORT`（默认 1615） | `panel/.env.stack.example:10`；`panel/docker-compose.stack.yml:87`；`panel/README-stack.md:76,83,179` |
| `SM75_PANEL_DATA` / `_DSH_DATA` / `_LEGACY_WORKSPACE` | `panel/.env.stack.example:17`；`panel/docker-compose.stack.yml:120`；`panel/docker-compose.stack.yml:122`；`panel/docker-compose.stack.yml:124` |
| `seccomp=unconfined` | `panel/docker-compose.stack.yml:85`；`panel/README-stack.md:83,109` |
| 面板健康检查 `curl -fsS http://127.0.0.1:1615/` | `panel/docker-compose.stack.yml:129`；`panel/README-stack.md:113` |
| external 网络 `sm75-bench-verifiers`（`172.30.4.0/24`）、静态 IP `172.30.4.5`、别名 `sm75-panel-v1` | `panel/docker-compose.stack.yml:326`；`panel/docker-compose.stack.yml:138`；`panel/docker-compose.stack.yml:140`；`panel/README-stack.md:79-94`；`panel/README-stack.md:54,61,94` |
| `SM75_PANEL_BENCH_IP` / `SM75_BENCH_NETWORK` | `panel/.env.stack.example:99`；`panel/.env.stack.example:100`；`panel/docker-compose.stack.yml:138`；`panel/docker-compose.stack.yml:326` |
| `FIRECRAWL_POSTGRES_PASSWORD`（必填） | `panel/.env.stack.example:31`；`panel/docker-compose.stack.yml:29,250` |
| `SEARXNG_SECRET`（必填） | `panel/.env.stack.example:32`；`panel/docker-compose.stack.yml:272` |
| `SEARXNG_CONTACT_URL`（强烈建议；留空可启动但三引擎不可用） | `panel/.env.stack.example:51`；`panel/docker-compose.stack.yml:273`；`panel/scripts/deploy-panel-stack-v1.sh:20` |
| `SM75_PROBE_TOKEN`（必填） | `panel/.env.stack.example:33`；`panel/docker-compose.stack.yml:92` |
| `SM75_BENCH_VERIFIER_KEY`（必填，≥32 字符） | `panel/.env.stack.example:34`；`panel/docker-compose.stack.yml:58,116`；`panel/README-stack.md:52,67,130` |
| `SM75_BENCH_IMAGE`（默认 4.1 GB 验证器镜像） | `panel/.env.stack.example:21`；`panel/docker-compose.stack.yml:63` |
| `SM75_EXTENSIONS`（compose 默认 `sql,speedtest`） | `panel/.env.stack.example:27`；`panel/docker-compose.stack.yml:115`；`panel/README-stack.md:143` |
| `SM75_BENCH_VERIFIERS` / `SM75_BENCH_PROXY_BASE` | `panel/docker-compose.stack.yml:117`；`panel/docker-compose.stack.yml:118`；`panel/README-stack.md:130` |
| `SM75_SINGLE_CONTAINER` / `SM75_PANEL_VERSION` / `SM75_DISABLE_BROWSER`（compose 默认 0 / v58 / 空） | `panel/.env.stack.example:15`；`panel/.env.stack.example:13`；`panel/.env.stack.example:107`；`panel/docker-compose.stack.yml:103`；`panel/docker-compose.stack.yml:105`；`panel/docker-compose.stack.yml:107` |
| `FIRECRAWL_HOSTIP` / `FIRECRAWL_HOSTPORT` | `panel/.env.stack.example:41`；`panel/.env.stack.example:42`；`panel/docker-compose.stack.yml:156` |
| `FIRECRAWL_URL` / `SEARXNG_ENDPOINT` | `panel/.env.stack.example:81`；`panel/.env.stack.example:83`；`panel/docker-compose.stack.yml:109`；`panel/docker-compose.stack.yml:34` |
| `SM75_ENGINE_ID/RUNTIME/URL/MODEL/KEY` | `panel/.env.stack.example:56`；`panel/.env.stack.example:58`；`panel/docker-compose.stack.yml:93`；`panel/docker-compose.stack.yml:95`；`panel/docker-compose.stack.yml:96`；`panel/docker-compose.stack.yml:97` |
| `MINERU_URL` / `MINERU_API_KEY` | `panel/.env.stack.example:54`；`panel/.env.stack.example:55`；`panel/docker-compose.stack.yml:111`；`panel/docker-compose.stack.yml:112` |
| 搜索栈镜像默认 tag（Firecrawl/Playwright/nuq/SearXNG/redis/rabbitmq） | `panel/docker-compose.stack.yml:148`；`panel/docker-compose.stack.yml:184`；`panel/docker-compose.stack.yml:246`；`panel/docker-compose.stack.yml:269`；`panel/docker-compose.stack.yml:212`；`panel/docker-compose.stack.yml:227`；`panel/README-stack.md:253-258` |
| 启动命令 / 仅起面板 / `--no-build --pull never` / 未选 search 时 `--no-deps` | `panel/README-stack.md:21-27`；`panel/scripts/README.md:27`；`panel/scripts/deploy-panel-stack-v1.sh:13` |
| 配置校验 `config --services` 期望 10 行 | `panel/README-stack.md:199` |
| 健康检查口径 | `panel/README-stack.md:113` |
| BenchLocal 验证器 3 容器与 `SM75_EXTENSIONS` / `SM75_BENCH_*` 接线 | `panel/README-stack.md:132-150` |
| 探针三接法 / P8 选 overlay | `panel/probe/deploy/README.md:7-13` |
| `deploy-probe.sh` 子命令与选项（`--panel-url`、`--advertise-url`、`--dry-run`、`--with-p8`、`--write-compose` 等） | `panel/probe/deploy/deploy-probe.sh:99,117-166` |
| `deploy-probe.sh` 退出码（0/2/3/4/5；check 失败 1） | `panel/probe/deploy/README.md:45` |
| 凭据处理（`--panel-token-file`/`--engine-key-file`，只打 `token=set(len=N)`） | `panel/probe/deploy/README.md:43` |
| `libnvidia-api.so.1` 与 `--nvapi-lib` | `panel/probe/deploy/README.md:47`；`panel/probe/deploy/deploy-probe.sh:151` |
| P8 二进制 `nvidia-pstated` v1.0.9 sha256 `4bf5b5eb…` | `panel/probe/deploy/README.md:48`；`panel/probe/README.md:17` |
| wrapper `probe-entrypoint.sh` 行为（`SM75_PANEL_URL` 非空起探针、`SM75_PROBE_DISABLE=1` 关、`SM75_PSTATE_DISABLE=1` 关 P8） | `panel/probe/deploy/README.md:49` |
| 跨机 env 示例（`SM75_PANEL_URL`/`SM75_PANEL_TOKEN`/`SM75_ENGINE_ADVERTISE_URL`） | `panel/probe/deploy/README.md:50-59` |
| `manifest.json` 重生成/校验（`build-manifest.sh [--check]`、`verify-bundle`） | `panel/probe/deploy/README.md:60`；`panel/probe/deploy/build-manifest.sh:1-5` |
| 探针 env 全表（`SM75_PANEL_URL` … `SM75_PROBE_P8_STUB`） | `panel/probe/README.md:35-53` |
| `SM75_PROBE_INTERVAL_S` 钳制 `[0.5,4]`（r6c 起） | `panel/probe/README.md:47,125`；`panel/probe/probe_core.py:557` |
| 探针状态（`v1.1.0-r6c` 已集成进 `vllm-sm75-rt:v0.2.1-clean-probe-r6c` 并部署） | `panel/probe/README.md:5` |
| `host` 17 键与命名空间口径 | `panel/probe/README.md:113-144` |
| 命令白名单 `p8`/`active`/`set_idle_timeout(30–86400)` | `panel/probe/README.md:69` |
| supervisor env（`PSTATE_GPUS/HIGH/LOW/IDLE_TIMEOUT/UTIL/CONFIRM/POLL/METRICS_URL/CMD_FILE/STATE_FILE/PID_FILE`） | `panel/probe/pstate-supervisor.sh:10-20`；`panel/probe/README.md:55` |
| 探针测试清单与总数（467 项） | `panel/probe/README.md:156-171` |
| RT 接入（镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`、行 env、P8）（可选；整仓） | `rt/README.md:10-36` |
| SM75 主线接入（`SM75_PANEL_AUTOSTART`、`POWER_MODE=pstate`、`PSTATE_*`）（可选；整仓） | `sm75/README.md:64,71-75` |
| 后端注册字段（可选；整仓） | `sm75/gpustack/backend-version-card-v1.md` |
| 离线构建与离线包 / SearXNG 挂载属主注记 | `panel/README-stack.md:209-217`；`panel/README-stack.md:237-241` |

## 十、相关文档

- [README.md](../../README.md) / [README.en.md](../../README.en.md) — 仓总览与快速开始
- [panel/docs/panel-deploy-from-zero.md](panel-deploy-from-zero.md) / [English](panel-deploy-from-zero.en.md) — 从零开始部署教程（TL;DR＋逐节）
- [panel/README-stack.md](../README-stack.md) — 独立面板栈部署与生产差异
- [panel/probe/README.md](../probe/README.md) — 探针帧字段与协议
- [panel/probe/deploy/README.md](../probe/deploy/README.md) — 探针部署脚本
- （可选；整仓）rt/README.md — Pure-RT 线与面板接入
- （可选；整仓）sm75/README.md — SM75 vLLM 主线参数逐项
- [panel/docs/platform.md](platform.md) — 平台界面实拍
- [panel/scripts/README.md](../scripts/README.md) — 面板镜像 load / 构建备件 prefetch 脚本用法
- [NOTICE.md](../../NOTICE.md) — 上游归属与许可
