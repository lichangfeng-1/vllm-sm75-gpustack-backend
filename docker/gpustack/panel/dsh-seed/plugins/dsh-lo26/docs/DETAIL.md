# dsh-lo26 详细说明

`@local/dsh-lo26` 是 Host-only DSH 插件，提供 LibreOffice 26 完整版 CLI 的导出能力（不包含配置页 `client.js`）。

## 能力

- 工具 `lo26_probe`：探测 soffice 可用性与版本（`--headless --version`），报告格式白名单与内置 kit 存在性（仅存在性检查，不调用）。
- 工具 `lo26_export`：单文件格式转换/导出，支持 PDF 滤镜选项。
- Skill provider：`lo26-full`（rank 600，来源 `bundled`），投递 `skills/lo26-full/SKILL.md`。

## 能力（1.1.0 新增 UNO）

- 工具 `lo26_uno`：托管执行 Python/UNO 自动化脚本（内联 `script` 或工作区 `scriptPath` 二选一）；返回 JSON `ok/exitCode/durationMs/timedOut/stdout/stderr/truncated/endpointMode`。**UNO＝容器内代码执行面**，仅可信脚本。
- 工具 `lo26_doc_info`：内置只读脚本 `lib/uno/doc_info.py` 经同款 runner 执行（不经用户脚本入口），返回类型/属性/页数/工作表/幻灯片/文本预览 JSON。
- 工具 `lo26_probe`：增顶层 `python` 对象与 `features.uno`；旧字段原样保留。
- 保留 `lo26_probe`/`lo26_export` 行为不变（1.0.x → 1.1.0 向后兼容）。

## 行配置（schemastery，volatile 可热更）

| 字段 | 默认 | 说明 |
|---|---|---|
| `sofficePath` | 空 | 空时回退环境变量 `SM75_LO26_SOFFICE`，再回退 `/opt/libreoffice26.8/program/soffice` |
| `timeoutMs` | 120000 | 单次转换总超时（1000–600000 ms） |
| `maxConcurrency` | 1 | 并发转换队列上限（1–4） |
| `profileRoot` | 空 | 空时默认 `<os.tmpdir()>/dsh-lo26-<uid>`（按 uid 隔离）；显式/默认目录不可写自动回退 `<home>/.cache/dsh-lo26-<uid>` → `os.tmpdir()`（直接建临时目录，不建共享子目录） |
| `maxInputBytes` | 209715200 | 输入文件上限（200MB） |
| `maxOutputBytes` | 524288000 | 输出文件上限（500MB），超限删除输出并报错 |
| `skillRank` | 600 | skill provider 优先级（非 volatile） |
| `pythonPath` | 空 | UNO Python 路径；空时回退 env `SM75_LO26_PYTHON`，再回退 `/opt/libreoffice26.8/program/python` |
| `unoEnabled` | true | `lo26_uno`/`lo26_doc_info` 总开关；false 时中文降级不 spawn |
| `unoTimeoutMs` | 60000 | 单次 UNO 调用总超时（1000–600000 ms，含 soffice 启动） |
| `unoMaxOutputBytes` | 1048576 | UNO 脚本 stdout/stderr 单流截断上限（前缀保留＋truncated 标记） |
| `unoMaxScriptBytes` | 65536 | 内联脚本或 scriptPath 文件大小上限 |
| `unoEndpointMode` | socket | `socket`（127.0.0.1 随机端口）或 `pipe`（命名管道，无 TCP）；非法值回退 socket |

## 临时目录隔离（1.1.1）

- 默认 `profileRoot = join(os.tmpdir(), 'dsh-lo26-<uid>')`（uid 来自 `process.getuid()`，非 POSIX 为 `user`），不再使用共享固定 `/tmp/dsh-lo26`；避免构建期 root 测试残留的 root:root 0755 目录导致运行期 uid1000 `mkdtemp` EACCES。
- 统一 helper `lib/tmpdir.js`：`makeTempDir({profileRoot, prefix})` 候选顺序＝显式非空 profileRoot → 默认 `<tmp>/dsh-lo26-<uid>` → `<home>/.cache/dsh-lo26-<uid>` → `os.tmpdir()`；逐级 `mkdirSync(recursive)`＋`accessSync(W_OK|X_OK)`＋`mkdtempSync(prefix)`＋`chmod 0700`，失败记录并自动回退，全失败返回含已尝试路径与末错的中文错误。
- `lo26_probe`（`dsh-lo26-py-`/`dsh-lo26-probe-`）、`lo26_export` runner（`dsh-lo26-`）、`lo26_uno`/`lo26_doc_info`（`dsh-lo26-uno-`）均走该 helper；`finally` 只删除本次临时 `dir`，不删 base。
- 镜像构建期 `node --test` 之后清理 `/tmp/dsh-lo26*` 并断言无残留（构建期 Dockerfile）。


## 格式与 PDF 选项

- 格式白名单：`pdf`、`html`、`epub`、`rtf`、`md`、`csv`、`txt`、`docx`、`xlsx`、`pptx`、`odt`、`ods`、`odp`。
- `pdfOptions` 白名单：
  - `SelectPdfVersion`：long，1/2/3（PDF/A-1b/2b/3b）；
  - `UseTaggedPDF`、`ExportBookmarks`、`EmbedStandardFonts`、`ReduceImageResolution`：boolean。
- PDF 滤镜串按输入类型选择 `writer_pdf_Export` / `calc_pdf_Export` / `impress_pdf_Export`，形如
  `pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"2"},"UseTaggedPDF":{"type":"boolean","value":"true"}}`，
  作为单个 argv 传给 `--convert-to`，不经过 shell。

## 隔离与执行

- 每次调用在 `profileRoot` 下新建 `dsh-lo26-<rand>/`（0700），含 `profile/`、`out/`、`home/`；
- 子进程 argv：`-env:UserInstallation=file://<profile>`、`--headless --norestore --nolockcheck --nodefault --nologo --convert-to <spec> --outdir <out> <input>`；
- 最小环境变量：`PATH`、`LANG=C.UTF-8`、`LC_ALL=C.UTF-8`、`HOME`、`TMPDIR`（后两者指向临时 home）；
- `detached: true`；超时向进程组发送 `SIGTERM`（`-pid`），3 秒后 `SIGKILL`；
- 输出目录必须恰产生 1 个文件、大小不超过 `maxOutputBytes`，再原子移入 `outputPath`；`finally` 清理临时目录；
- 不覆盖已存在输出；不触碰内置 office / office-kit / `dsoffice`。

## UNO 执行与隔离（1.1.0）

- 端点：socket 模式 `net.listen(0,'127.0.0.1')` 取随机空闲端口后关闭，`--accept=socket,host=127.0.0.1,port=N;urp;…`（探针实测 `/proc/net/tcp` 仅 `0100007F:<port>` LISTEN）；pipe 模式 `--accept=pipe,name=dsh-lo26-<pid>-<rand>;urp;…`，finally 尽力 `unlink /tmp/OSL_PIPE_0_<name>`（探针观察到 killpg 后残留）；代码/配置不出现对外地址。
- 时序：起 soffice（后台不等待；`-env:UserInstallation=file://<tmp>/profile --headless --invisible --norestore --nolockcheck --nodefault --nologo --accept=…`）→ 立即 spawn `program/python <script.py>`（脚本自行轮询 `UnoUrlResolver`，实测 ~0.4s 可连）→ python 结束/超时后对 soffice 进程组 `kill(-pid,SIGTERM)`→3s `SIGKILL`；socket 端口冲突（soffice 早退且 stderr 命中 bind 类字样）时换端口重试 1 次。
- env：仅 `minimalEnv(home)`＋`LO26_UNO_ENDPOINT/LO26_ARGS/LO26_ARGS_FILE/LO26_WORKSPACE/LO26_TMPDIR/LO26_PROFILE/LO26_SOFFICE`；不继承面板进程环境/凭据；无 shell；args 经 JSON 文件传递不拼 argv。
- 上限：脚本 64KiB、args 序列化 16KiB、stdout/stderr 每流 1MiB（前缀保留＋`truncated`）；`scriptPath` 必须在工作区根内、`.py`、普通文件（无根时拒绝含 `..` 片段）。
- 队列：与 `lo26_export` 共享 `maxConcurrency` 信号量（默认 1）。
- 探针实测（设计窗 P1/P2，`--network none`）：安装 604ms；docx 读取 220–227ms；Writer 新建编辑导出 docx+PDF 79–107ms；Calc 读写/公式 135–174ms；PDF 打开/往返 267–289ms。**禁区**：PDF 导入文档 `insertNewByIndex`/`remove` 页崩溃 soffice（URP bridge disposed）；PDF 表单域导出无 AcroForm（UNKNOWN）。
- **v25 真机更正**：`draw_pdf_import` 在当前 vendor 集合（无 `libobasis26.8-extension-pdf-import`）下**回落 Writer 文本导入**——`DrawingDocument` 服务=false，`getDrawPages()` 命中 Writer 绘图层（恒 1 页），早期设计的 pages=1 属此兜底而非真实 PDF 对象；`lo26_doc_info` 对 .pdf 返回 `documentType:"pdf_unimported"`＋`pdfNote`，不给页数/预览。PDF 表单新路径（draw ControlShape＋FilterData `ExportFormFields=True`）复测仍无 `/AcroForm`（UNKNOWN 维持）。真实 PDF 对象能力需增装 pdf-import 扩展 deb（后续候选）。

## 降级

- `apply` 不抛异常：`tools` 缺失时记日志返回；`skills` 缺失时仅跳过 skill provider；`tools.register` 抛错仅记日志；
- `sofficePath` 不存在时 `apply` 仅警告一行 `lo26 probe: missing …`；`lo26_export` 返回中文不可用提示且不 launch 进程；
- `unoEnabled=false`/UNO Python 缺失/脚本越界/超限/超时均中文降级，不影响 `lo26_probe`/`lo26_export`/内置 office/kit。
