# GPUStack 自定义后端注册卡 · vllm-sm75-gpustack

> 注：本文件是 RT 线目录内的后端注册卡（与整仓 SM75 线的同名卡同源）；文中 `sm75/gpustack/...` 为整仓路径（可选）——仅拉 `rt/` 时这些文件不存在，RT 自足的 env 摘要见 [env.example](../env.example) 与 [README.md](../README.md) §二。

在 GPUStack **v2.3.1** 上注册一枚自定义 vLLM 后端（0.35 官方基座链镜像），把 SM75 八卡档位带进平台。
**入口覆盖按形态决定**（面板形态必须覆写，不用面板可留空，见 §一），**执行命令留空**。

> 本文源码行号一律取 **GPUStack v2.2.3 正式版源码**（上游正式版；本仓不含这些文件）；开发态检出行号不同，别混用。v2.3.0／v2.3.1 已实测兼容，注册字段、版本名、镜像与入口不变。

## 一、注册表单逐项

| 字段（界面名 ／ 接口键） | 填什么 | 为什么 |
|---|---|---|
| 后端类型 type | 自定义（custom） | 不走内置镜像目录，镜像由这个仓构建 |
| 版本名 backend_version | `sm75-qwen4-v017cn-r33df6-custom` | 数字形态＋`-custom` 后缀。GPUStack 用版本名是否含 `-custom` 判断镜像内有无 Ray：不含一律回落 Ray，而标准镜像不带 Ray。加 `-custom` 就是把"镜像里没有 Ray"告诉平台 |
| 镜像名称 image_name | `vllm-sm75-gpustack:v0.1.7-cn-r33df6`（或你 build 出的 tag） | 完整 tag 写进这一个字段，不拆成"仓库＋标签"两处。镜像含面板负载与扩展模块，同一枚可承担"跑模型／起面板／起校验容器／工作台"多种角色 |
| 框架 custom_framework | `CUDA` | 该字段用于部署与兼容性检查 |
| 入口覆盖 entrypoint | 推荐 `python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve` | GPUStack 用这一格**整条覆盖**镜像 ENTRYPOINT。包装只在模型行设了 `SM75_PANEL_AUTOSTART=1` 时先把面板拉到后台，其余时候原样 exec serve，所以不设开关时行为与"留空"完全一致。**留空**仍是合法形态（只有模型、没有面板） |
| 执行命令 run_command | 留空 | 留空＝沿用 GPUStack 内置默认命令与版本门参数；填了才进替换分支，内置拼装被顶掉 |

## 二、执行命令默认模板（留空时 GPUStack 实际生成的形态）

容器命令 `vllm serve`，参数序列：

```
vllm serve  <模型路径>  <GPUStack 版本门参数>  <后端参数粘贴块>  --host <worker IP>  --port <端口>  --served-model-name <对外模型名>
```

- 模型路径是第一个位置参数，所以粘贴块里不用写 `${MODEL}`。GPUStack 对后端参数不做模板渲染，`${MODEL}`／`{{model_path}}` 会原样送到引擎。
- 尾补的三条（host/port/served-model-name）由平台在你没写的时候自动补上，粘贴块里也不用写，写了就成了重复参数。
- `--max-model-len` 必须由粘贴块提供：用户参数里没有它时，平台按推导值注入 8192，大上下文会被静默砍掉。
- 若一定要显式填执行命令，可用模板变量只有 `{{model_path}} {{port}} {{worker_ip}} {{model_name}} {{gpu_count}} {{gpu_ids}}`；注意合法的是双花括号 `{{ }}`，参数块里出现的必须是零个 `{{`。

## 三、三句声明（逐字，部署时照此执行）

- 仅单机部署，分布式未验证
- 投机解码通过参数行 `--speculative-config` 开启（DF2 dflash n7，草稿模型绝对路径写在参数行里）；部署对话框不勾选投机解码
- MTP 部署对话框不启用；后续可以草稿模型绝对路径参数行开启

第二句的机制原因：UI 的投机解码注入位排在用户参数之前，勾选后与参数块同族参数重复；DF2 投机由 SM75 线参数块（整仓 `sm75/gpustack/args-paste-v1.txt`，可选；仅拉 rt/ 时见 `rt/README.md` 与 `rt/env.example`）末行的 `--speculative-config` 契约值承载，配合环境变量 `VLLM_SM75_QWEN4_DFLASH=1`、`VLLM_SPEC_DECODE=1`。

## 四、部署对话框逐项

取得两枚粘贴块只用这一条形：`git -c core.autocrlf=false clone <url>`（`<url>` 替换为你的地址）。这不是风格问题，原因写在 §五 末。

| 字段 | 填什么 |
|---|---|
| 后端版本 | `sm75-qwen4-v017cn-r33df6-custom` |
| 后端参数 | 整块粘贴 SM75 线参数块（30 行；整仓路径 `sm75/gpustack/args-paste-v1.txt`，可选——仅拉 rt/ 时不存在，可跳过本行或向 sm75 线取该文件；终态实跑配置：Qwen4-35B-A3B-FP8·8×T10·TP8+EP8+DCP4·NVFP4 KV·DFlash2 n7 投机·1M 上下文）。一行一条，**行内任何位置不得含空格或制表**；值一律等号形，JSON 值必须写成 `--flag={…}` 紧贴等号，不许写 `--flag {…}`；末行 `--speculative-config` 的草稿模型路径按你的盘上位置改（生产行 178 另带 `--reasoning-effort-map={"max":"xhigh","medium":"high"}` 兼容映射条；SQL 页与工作台已直接发 `xhigh`／`high`／`low` 或走 OFF 路径。若手工加入，须同步改 `sm75/gpustack/lint-paste-v1.sh` 的 30 行契约与常量表） |
| 环境变量 | 整块粘贴 SM75 线 env 块（70 行；整仓路径 `sm75/gpustack/env-paste-v1.txt`，可选——仅拉 rt/ 时不存在，改用 `rt/env.example`；一行一条 `KEY=VALUE`，含 NVFP4 KV 预填窗口门 `SM75_NVFP4_MAX_LOCAL=8192`，含 `GPUSTACK_MODEL_VRAM_CLAIM`／`GPUSTACK_MODEL_RAM_CLAIM` 两项申报值，**不许省**：没有它们，平台按启发式算出超额显存需求，模型会一直排队、界面不报错也不给原因。换机器按实测重算） |
| 投机解码 | 对话框不勾选；由参数行 `--speculative-config`（DF2 dflash n7）开启 |
| 副本数／worker | 1 台 8 卡 worker，`--tensor-parallel-size=8` 已在参数块里 |

> 终态三档（2026-12-24）：生产＝`Qwen4-35B-A3B-FP8-opt-r33df6-df2-ml8192`（bv `sm75-qwen4-v017cn-r33df6-custom`，镜像 `v0.1.7-cn-r33df6`，DF2 投机＋NVFP4 KV＋`SM75_NVFP4_MAX_LOCAL=8192`＋`--reasoning-effort-map`；r33df6＝r33df5＋SQL 页 `reasoning_effort` 选项对齐＋console 同源代理解 CORS；回退面行 177 r33df5／176 r33df4／174 r33df3）／无投机＝`Qwen4-35B-A3B-FP8-opt-r33dcdc3-ml8192`（bv `…-r33dcdc3-custom`，镜像 `v0.1.7-cn-r33dcdc3`，NVFP4 KV＋ml8192，无 `--speculative-config`）／回退＝`Qwen4-35B-A3B-FP8-opt-r33dcdc2`（bv `…-r33dcdc2-custom`，镜像 `v0.1.7-cn-r33dcdc2`，KV `fp8_e4m3`）。相对生产档：无投机档删 `--speculative-config` 行并把 env `VLLM_SPEC_DECODE=1`→`0`（`VLLM_SM75_QWEN4_DFLASH` 一并置 0）；回退档再把 `--kv-cache-dtype=nvfp4`→`fp8_e4m3`（`SM75_NVFP4_MAX_LOCAL` 对 fp8 KV 无作用，可留可删）。

这些写法是硬性的，因为 GPUStack 会把表单里的每一行再用 shlex 切一遍，而 JSON 掩码**只在 `=` 紧跟 `{` 或 `[` 时才触发**。从别处档位抄来的空格形 `--engram-config {"cpu_offload":true}` 会拆成两个 token、值退化成非法 JSON；引擎不一定报错，只是把这一项吃掉——静默降能。抄完先跑 §五 的护栏。

## 五、手改后复检

```
# 可选（仅整仓；需先 git clone 整仓）：
bash sm75/gpustack/lint-paste-v1.sh --args sm75/gpustack/args-paste-v1.txt
# 仅拉 rt/ 时无此护栏脚本：以 rt/README.md §二 与 rt/env.example 的键值为准
```

- 做什么：把粘贴块再跑一遍结构护栏（行形态／键唯一／行数／尾补参数排除等门）。改值、乱序、增删行、原地留一行空行都会点名到具体行号。
- 为什么：注册卡与教程里的块是人手复制粘贴的，生成器那道门只保护生成那一次；表单里那一份没有第二道锁。
- 预期输出：绿｜行加末行 `LINT_PASTE_OK`，退出码 0。
- 失败怎么办：按文案点名的那道门改回粘贴块本身，不要改护栏脚本。
- 确要改档（改值／增删行／换顺序）时**两处一起改**：粘贴块本身，与护栏脚本（整仓 `sm75/gpustack/lint-paste-v1.sh`，可选；仅拉 rt/ 时无）里的常量表；只改一处必红——这是设计而不是故障。

### 为什么偏偏 `.txt` 块会中招

仓内 `.gitattributes` 已给 `*.txt` 与 `*.sh`／`*.py`／`*.md`／`*.json`／`Dockerfile*` 等写了 `text eol=lf`，正常 git 检出会保持 LF。但绕过 git 的取件（zip 下载、手工复制）仍可能把整仓的 `sm75/gpustack/env-paste-v1.txt` 与 `sm75/gpustack/args-paste-v1.txt`（仅 rt/ 时见 `rt/env.example`）变成 CRLF；CRLF 块贴进表单＝每行尾部多带一个 CR。护栏对它是**响亮失败**（L0 前置直接退 2 并打印 CR 个数）；保险做法是用 `git -c core.autocrlf=false clone <url>` 重新检出。

## 六、阶段二门禁项（本地判不了，实机用只读探针）

| 门禁 | 秒级探针 | 判据 |
|---|---|---|
| 镜像在服务器可用 | `docker images vllm-sm75-gpustack` | 有该 tag；否则先 build/load |
| 容器按 GPUStack 形态起来 | GPUStack 实例页看容器状态＋`docker ps` | host 网络、特权、`--shm-size=64g`、restart 不自动拉起 |
| shm 真值 | 容器内 `df -h /dev/shm` | 64 GiB；不是则 `GPUSTACK_MODEL_RUNTIME_SHM_SIZE_GIB` 未生效 |
| env 真值 | 引擎进程 `/proc/<pid>/environ` | 粘贴块键值逐一在位；面板回显不算证据 |
| 档位未被钳 | `GET /v1/models` ＋引擎启动日志的 max_model_len | 与参数块一致；出现 8192 即参数块没进 |
| 时区 | 容器内 `date +%z` | `+0800` |
| 对外名回显 | `GET /v1/models` | 与部署时模型名一致 |