# AI agent 部署提示词 · 面板独立版 panel-v58

> **用法**：把下面「可复制提示词」整块复制给你的 AI agent（需要有终端访问权限）。agent 会先只读检查环境、向你确认关键选项，再按步骤下载校验、加载镜像、部署并验收；全程不得打印任何密钥值。
> 单文件副本也随 Release 资产发布：`agent-deploy-prompt-v58.md`。英文镜像：[agent-deploy-prompt.en.md](agent-deploy-prompt.en.md)。

## 可复制提示词

```text
你是一名部署工程师。请在这台 Linux 主机上部署 SM75 面板独立版 panel-v58（镜像 sm75-panel:v58），使用本仓 panel/ 目录的脚本与 GitHub Release「panel-v58」的资产。请严格按下面的步骤执行，任何一步失败即停并如实回报，不要跳过校验，也不要改用未授权的镜像或替代方案。

【第 0 步 · 只读环境检查（先做，不改任何东西）】
- 确认架构与系统：uname -m（须 x86_64）、uname -a
- 确认 Docker 与 Compose：docker version、docker compose version（需要 Docker 29.x 与 docker compose 插件）
- 确认磁盘：df -h（目标盘可用空间建议 ≥ 9 GB；下载分卷约 2.7 GB + 镜像约 4.65 GB）
- 确认端口与已有项目：ss -ltn 看 1615（或你打算用的端口）是否被占；docker compose ls 看是否已有名为 sm75-stack 的项目；docker network ls | grep sm75-bench-verifiers 看 external 网络是否存在
- 把检查结果用几行摘要列出来；若有冲突，先不要动手，按第 1 步向用户确认

【第 1 步 · 向用户确认（一次性提问，不要反复打扰）】
- 目标目录（默认：当前仓库的 panel/ 目录；或你解包部署包的目录）
- 要部署的组件：仅面板（panel）／面板+搜索栈（panel+search，推荐默认）／再加 BenchLocal（panel+search+bench）
- SEARXNG_CONTACT_URL：联系邮箱或 URL（形如 mailto:you@example.com 或 https://example.com/contact；用户可选 skip，但搜索三引擎会不可用）
- 面板端口（默认 1615）
- 若已有同名 sm75-stack 项目或端口冲突：是否用自定义 compose 项目名 -p <名称>（不要覆盖已有项目）

【第 2 步 · 取得文件】
- 若还没有仓库：git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git && cd vllm-sm75-gpustack-backend && git checkout panel-v58
- 若只需部署包：从 Release panel-v58 下载 panel-v58-deploy-bundle.tar.gz 与 ASSETS-SHA256SUMS-v1.txt，校验后解包到目标目录（解包后有 panel/ 目录）

【第 3 步 · 下载并校验资产（必须校验，失败即停）】
在 <repo>/panel/.panel-assets/ 下下载（URL 前缀 https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58/）：
- ASSETS-SHA256SUMS-v1.txt
- sm75-panel-v58.tar.gz.part-aa（面板镜像分卷，1.46 GB）
- 若选了 search 组件：sm75-search-stack-v58.tar.gz.part-aa（搜索栈 6 镜像包，1.25 GB）
然后执行：cd panel/.panel-assets && sha256sum -c ASSETS-SHA256SUMS-v1.txt --ignore-missing
必须全部 OK；任何 FAIL 或缺失都停下回报（不要忽略、不要重试换源）。

【第 4 步 · 载入镜像】
- bash panel/scripts/load-panel-image-v1.sh      → 期望看到 PANEL_VERIFY_OK 与 PANEL_LOAD_OK id=sha256:00c5d75364e4e2c22242d64ea394d4088614fe6029551407b0a7d36922b2f29b
- 若选了 search：bash panel/scripts/load-search-stack-v1.sh → 期望看到 SEARCH_VERIFY_OK 与 SEARCH_LOAD_OK images=6
- 若选了 bench：先确认本机已有镜像 sm75-bench:20261228-v1（约 4.1 GB，非公开 registry）；没有则停下，告诉用户需要向提供方获取离线 tar 后 docker load，或改选不带 bench 的组件

【第 5 步 · 部署】
- 若用户给了 contact_url：把它写入 panel/.env（如 .env 不存在则先 cp panel/.env.stack.example panel/.env 并 chmod 600）的 SEARXNG_CONTACT_URL=... 行
- 运行：bash panel/scripts/deploy-panel-stack-v1.sh --components <选定组件，如 panel,search> --non-interactive
  （若用户选择 skip contact_url，则加 --skip-contact-url；若改了端口，先在 panel/.env 写 SM75_PANEL_PORT=<端口>）
- 期望退出码 0 且输出 DEPLOY_OK components=... url=http://127.0.0.1:<端口>/
- 任何非 0 退出：停下，记录退出码与关键错误行，进入第 8 步回报

【第 6 步 · 验收（只读）】
- docker compose -f panel/docker-compose.stack.yml ps：sm75-panel 必须 healthy；若选了 search，searxng 与 firecrawl-api 必须 healthy；若选了 bench，3 个 sm75-bench-* 必须 healthy
- curl -fsS http://127.0.0.1:<端口>/ 应返回页面 HTML（非空）
- 不要打开或打印 .env 里的密钥值
- 无浏览器验收（HTTP 级；无桌面环境也适用；不得打印/复述密钥值，密钥只写临时文件并用完即删；替换 <端口> 为实际端口，默认 1615）：
  C=$(docker compose -f panel/docker-compose.stack.yml ps -q sm75-panel)
  umask 077   # 临时文件创建即 0600（key/cookie）
  docker exec "$C" cat /var/lib/gpustack/panel/key > /tmp/.sm75_key && chmod 600 /tmp/.sm75_key
  python3 -c 'import json,sys; print(json.dumps({"token": open("/tmp/.sm75_key").read().strip()}))' > /tmp/.sm75_login.json && chmod 600 /tmp/.sm75_login.json
  curl -sS -c /tmp/.sm75_cookie -H 'Content-Type: application/json' --data-binary @/tmp/.sm75_login.json -o /dev/null -w 'login_http=%{http_code}\n' http://127.0.0.1:<端口>/console-api/login
  curl -sS -b /tmp/.sm75_cookie -o /dev/null -w 'session_http=%{http_code}\n' http://127.0.0.1:<端口>/console-api/session
  curl -sS -b /tmp/.sm75_cookie -X POST -H 'Content-Type: application/json' --data '{}' -o /dev/null -w 'harness_start_http=%{http_code}\n' http://127.0.0.1:<端口>/console-api/harness/start
  rm -f /tmp/.sm75_key /tmp/.sm75_login.json /tmp/.sm75_cookie
  期望 login_http=200、session_http=200、harness_start_http=200（匿名 GET /console-api/session 亦 200）

【第 7 步 · 汇报给用户】
- 面板 URL：http://<本机地址>:<端口>/
- 已部署组件与容器清单（名称/状态摘要，用 docker compose ps）
- 首次登录：打开页面按提示设置访问密钥（不要打印、不要复述任何密钥值，也不要把它写进对话或日志）
- 搜索是否启用、SEARXNG_CONTACT_URL 是否填写（只写"已填/已跳过"，不写值）

【第 8 步 · 失败回报（同样重要）】
- 说明失败发生在哪一步、退出码、关键错误（可附 docker compose -f panel/docker-compose.stack.yml ps 与 docker compose -f panel/docker-compose.stack.yml logs --tail 80 的摘要）
- 给出最小修复建议（例如：缺搜索镜像 → 先跑 load-search-stack-v1.sh 或改 --panel-only；缺 bench 镜像 → 获取离线 tar；端口冲突 → 改 SM75_PANEL_PORT 或 -p 项目名）
- 不要擅自大改配置、不要删除任何数据卷（禁止 docker compose down -v）、不要动其它容器或项目

【安全约束（全程有效）】
- 不得打印、写入对话/日志/命令回显任何密钥、令牌或 .env 中的敏感值
- 不得删除数据卷或已有容器；不得改动与本次部署无关的容器/网络/镜像
- 不得改用未授权镜像、不得跳过 sha256 校验、不得伪造成功结果
```
