---
name: gpu-debug-playbook
description: GPU/vLLM/GPUStack 推理服务的调试判据手册（8×T10 SM75 实战）。触发：推理服务"慢/失败/不生效"、优化疑似没生效、测速 A/B 判据、补丁/kernel 搬运评估、数值对拍、GPUStack 部署/切换、面板 UI 验收（浏览器逐页/工作台 400/登录密钥）、视频素材被拒、功耗 P-state 异常、假绿排查。
---

# GPU 推理服务调试手册

**判据手册（非教程）。按需加载：先看「症状路由」，只读命中的那一篇 reference；不要整包通读。**

核心信念：没报错 ≠ 在干活；日志有 ≠ 生效；平均值 ≠ 结论；日志没有 ≠ 没发生。

## 六条铁律（任何结论先过这六条）

1. **双证**：结论＝需求原文＋本轮现读取数（盘/运行时）；自报、记忆、转述不算证据。
2. **证据随 I/O**：原始响应逐字节落盘（含异常）；禁事后补存、禁美化冒充原文。
3. **存在≠接线（三层）**：静态匹配 → 运行态必经调用点 → 真实消费者（业务证）。CLI 参数变体：env 进容器 → **全库 grep 消费点** → 运行时门满足。
4. **缺席不能当证据**：判"没发生"必须有正向指纹（产物 sha / 计数器 / mtime）；日志没搜到可能只是信道盲区。
5. **单变量与同尺**：A/B 只变一个；差值只在同仪器同口径内成立；逐档符号优先于均值。
6. **失败语义先写**：动生产前写明失败如何恢复＋回退命令；不留中间态，同类失败第二次即升级方案。

## 四段工作流

1. 零卡前置：dry-run / 读调用点 / sha 钉基线 / 写窗口件（判据＋回退）/ 夹具先在旧件抱红。
2. 核收：盘级核对前置产物（不信自报）。
3. 一窗执行：一组单变量；边起边采日志；起服门全过才测；失败一次即回退。
4. 判定收口：写清 红 / 绿 / 未验证；带内判据≠已修复；判负写明否的是什么形态。

## 症状路由（只读命中的一篇）

| 症状 | 先读 |
|---|---|
| 优化开了没效果/没激活；开关"全有全无" | `references/evidence-and-gates.md` |
| prefill 有效 decode 反而伤（或反向）；要分相门控 | `references/shape-and-phase-gating.md` |
| 测速忽高忽低、A/B 结论横跳 | `references/perf-measurement.md` |
| 想搬别人 patch/kernel 先判值不值 | `references/porting-third-party.md` |
| 结果对不上、logprob 对拍 | `references/numeric-judging.md` |
| GPUStack 部署/切行/改配置/日志取证 | `references/gpustack-ops.md` |
| 新机/换卡/换驱动/超频/架构选型前体检；P2P/AllReduce/A2A/热测基准 | `references/platform-environment-probe.md` |
| 功能被框架校验直接拒（NotImplementedError/only supports/allowlist） | `references/framework-gate-patching.md` |
| 怀疑"假绿/假红"想确认同类 | `references/false-signals-catalog.md` |
| 面板九档断（WS/TAB_NOT_OWNED）、视频 400/帧数不符、合并镜像后 P8 消失 | `references/panel-and-video-gates.md` |
| 面板报错/按钮消失/工作台 400/登录页密钥不对（独立面板容器） | `references/panel-ui-e2e-and-release.md` |
| 取件/推送（raw 被掐、codeload 断、Data API 推送） | `references/upstream-fetch-and-push.md` |

## 工具优先级（面板测试/测速）

1. **Edge 插件控制 Edge**（Qoder Browser Connector：`browser-use` 技能，`node_repl` `@qoder-space/browser-use`）——首选。
2. **Qoder 内置浏览器**（Qoder 会话可自行打开侧边栏内置浏览器；`in-app-browser` 技能）——次选。
3. **脚本兜底**（Edge headless＋CDP、curl/HTTP 直测）——仅当 1/2 不可用时使用，并在记录中标明。

> 禁止静默降级：从 1→2→3 要写明原因；外部浏览器连接不可用时不冒充内置浏览器结果。

## 环境要求与约束

- **环境**：Qoder Desktop（技能/插件加载）；目标推理服务运行于 GPUStack v2.x ＋ vLLM / fastllm / SM75 定制链；`scripts/` 纯 Python stdlib、可离线；面板 UI 实测需浏览器（Edge＋Connector 或 Qoder 内置浏览器）或脚本兜底（本机 Edge headless / Node WebSocket）。
- **数据假设**：读数为 8×Tesla T10（SM75）＋GPUStack＋vLLM 0.35 等案例环境的实读；换硬件/换平台须重新实测，禁止外推。
- **约束**：仅提供方法与判据，**不含**机器路径、内网地址、凭据（凭据从本机凭据目录取、零转录）；`scripts/` 只做只读探测或由调用者传参；证据件不改写；不得跳过铁律与门；读数为本轮现读；无法验证写 UNKNOWN。
- **不替代**：不替代目标平台的最终验收，不承诺跨环境一致。

## 十道常设门（速览）

1. **原生标记门**：优化自报激活行（带真实形状参数）；不激活也打原因行。无标记的"生效"不信。
2. **sha 链门**：注入/构建前后三侧 sha 对拍（本地包/镜像内/期望值），缺一条即红。
3. **dry-run 双通道门**：GNU patch（fuzz 0）＋ git apply **在 git 仓库外**；结论必须一致。
4. **起服门**：health＋卡数＋关键资源读数＋日志标记现读对拍；显示值变化要有自洽等式。
5. **夹具抱红门**：新判据先在旧/坏件上触发；同输入两跑不逐位等 ⇒ JUDGE_INVALID。
6. **带内判据门**：噪声上界先实测；阈值只抓灾难级差异，措辞不得升级为"已修复"。
7. **行序独立门**：新增日志不依赖行号/第 K 条；验证＝改前改后同一抓取件 diff。
8. **冷缓存门**：restart 后第一趟不作数（首趟预热）；三趟取中位。
9. **几何对照门**（搬运类）：先算「串行长度因子 × 并行度因子」；任一同向恶化 ⇒ 预期写"可能为负"并先跑短档定符号。
10. **回退门**：回退命令逐条可执行＋回退后 sha/速度回基线带内，才算回退成功。

## 高频假绿（细节见 references）

- 管道尾退出码：`cmd | tail` 的 RC 恒 0。
- `grep` 零命中 / `head` 截断。
- git apply 在仓库内：Skipped patch 仍返 0。
- "日志无编译⇒没编译"：worker 日志不上浮是常态 → 用产物 sha/mtime 对拍。
- `None == None`：对拍前不验非空。
- 单次抽样：同配置 147→182→167→182（8%）；docker cp 不保 mtime；回显≠生效值。

## 交付自检（硬约束；不满足不得称"完成/通过"）

- 结论句＝结论＋证据（`文件:行号` / 命令输出 / sha）＋未验证项；缺读数写 UNKNOWN。
- 不得用管道尾退出码判"命中/不存在/权限"；判"生效"须有正向指纹。
- 改前有回退面；证据件不改写；凭据零转录；读数为本轮现读（不是记忆里的旧读数）。

## 资源（按需）

- `references/*.md`：按上表路由按需读；`scripts/`（`selfband.py`/`sha_chain.py`/`marker_check.py`/`bench_probe.py`，纯 stdlib 可离线）；`assets/`（任务书/窗口件/判定件模板）。
- `CHANGELOG.md`：历轮更新与纠错（按需，不预读）。
