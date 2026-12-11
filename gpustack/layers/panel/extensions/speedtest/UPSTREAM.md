# 测速扩展上游同步记录

- 上游仓：`gengchaogit/llm_speedtest`
- 本次对齐提交：`07895cffd90bb9ff4847695ed7f90d097832518c`（`update gpu type`）
- 上游版本：v3.5
- 取件方式：GitHub API raw 媒体类型（递归树 `truncated=false`）

## 上游变更摘要（v3.0 → v3.5）

两版之间共 12 个提交，主体为 v3.5 大版本。主要功能面：

- 测速模式：一维扫频之外新增 **2D 并发×上下文矩阵** 与 **稳态持续解码** 两种模式。
- 任务类型：新增 `general / code / structured / prose / prefill_16k / reasoning` 任务集与对应系统提示词。
- 熔断：新增流式周期重复检测（死循环自动中止）。
- 后端：新增 CLI 模式、Prometheus `/metrics` 抓取、校验哈希与直传远端；HTTP/2 连接池。路由集合不变（11 条，增删 0）。
- 排行榜：新增帕累托前沿、六维雷达、2D 矩阵透视、贡献者榜与筛选胶囊；移除翻译外链改纯本地双语；Chart.js 固定为 `4.4.1`。
- 两个 HTML 的 DOM 编号**只增不减**，旧编号全部保留。

## 本地集成与合并结果

包内两份 HTML 与上游原件逐字节相同；本地集成分三层，均不改页面字节：

| 本地项 | 位置 | 合并结果 |
|---|---|---|
| 面板代理注入外观/凭据脚本 | `ultra/source/console/original-tests.mjs` | 依赖 `<head>`：新页存在；注入幂等标记不冲突 |
| 默认参数覆盖 | 同上，`let d_<name>` 与 `const savedMinLength` 精确替换 | 各命中 1 次 |
| 引擎地址/模型名/密钥注入 | 同上 | 新页各命中 1 次 |
| 采样参数注入 | `public/benchmark-sampling.js` | 6 个编号在新页均存在 |
| 结果采样脚本挂载 | 代理在 `</body>` 前插入 | `</body>` 命中 1 次 |
| 面板入口与就绪标记 | `manifest.json` 的 `original_ui=1`；服务端固定读取规范名文件 | 新件带版本后缀，部署时切换 |
| 面板自动基准运行器 | `benchmark-runner.py` 导入 `execute_single_request` 并改写流式客户端 | 新签名仅在尾部追加可选参数，前 11 个位置参数不变 |

结论：新版本可直接承接现有全部本地集成，无需改动面板代码。

## 已知边界

- 排行榜的数据来自浏览器直连上游 Supabase 与 jsDelivr Chart.js，内网无外网时页面可打开但无数据；旧版同样如此。
- 上游新增的独立 2D 矩阵免部署版未纳入本包，面板仍以 Python 后端页为唯一测速入口。