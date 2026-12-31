# @local/dsh-lo26

LibreOffice 26 完整版 CLI＋UNO/Python 自动化的 DSH Host 插件（Host-only，无 `client.js`）。

- 工具：`lo26_probe`（可用性/版本/UNO Python 探测）、`lo26_export`（多格式导出与 PDF 滤镜选项）、`lo26_uno`（Python/UNO 自动化脚本执行，**容器内代码执行面，仅可信脚本**）、`lo26_doc_info`（UNO 只读文档元数据）
- Skill provider：`lo26-full`（rank 600），资源目录 `skills/lo26-full/`
- 配置：行配置 `lo26`（`cordis.patch.yml` 仅 `- insert:` 一行），字段含 `sofficePath`/`timeoutMs`/`maxConcurrency`/`profileRoot`/`maxInputBytes`/`maxOutputBytes`/`skillRank`，1.1.0 新增 `pythonPath`/`unoEnabled`/`unoTimeoutMs`/`unoMaxOutputBytes`/`unoMaxScriptBytes`/`unoEndpointMode`；1.1.1 起 `profileRoot` 留空默认 `<tmp>/dsh-lo26-<uid>`（按 uid 隔离），不可写自动回退 `~/.cache/dsh-lo26-<uid>` 或系统临时目录（详见 `docs/DETAIL.md`）
- 格式白名单：pdf、html、epub、rtf、md、csv、txt、docx、xlsx、pptx、odt、ods、odp
- PDF 选项白名单：SelectPdfVersion(1/2/3)、UseTaggedPDF、ExportBookmarks、EmbedStandardFonts、ReduceImageResolution
- UNO 隔离：仅 `127.0.0.1` 随机端口或命名管道、每次独立临时 profile、超时强杀进程组＋finally 清理、脚本/args/输出限额、`unoEnabled` 可关
- 零 `dependencies`；零网络；不触碰内置 office / office-kit / `dsoffice`

依赖镜像能力：`sm75-panel:v25` 起镜像含 `libobasis26.8-pyuno`（`/opt/libreoffice26.8/program/python`，Python 3.13.x）与 `libobasis26.8-python-script-provider`；旧镜像下 UNO 两工具中文降级、导出不受影响。

打包：`dsh-seed/plugins-pkg/dsh-lo26-1.1.1.tgz`（确定性 USTAR/gzip），校验见同目录 `SHA256SUMS`（1.0.0/1.0.1/1.1.0 旧行保留）。

安装：由面板 seed（`console/dsh-seed.mjs` 的 `LOCAL_PLUGINS`）通过 DSH 插件管理器 `dsh plugin --profile web add <tgz>` 标准安装；seed 检测已装版本与源清单不一致时自动升级。

详见 `docs/DETAIL.md` 与 `skills/lo26-full/SKILL.md`。
