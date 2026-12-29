---
name: lo26-full
description: "当需要把文档导出为 html/epub/rtf/md 等内置 office 工具不支持的格式，或需要 PDF/A、Tagged PDF、书签、嵌入标准字体、图片压缩等 PDF 滤镜选项时，使用 lo26_export；需要 LibreOffice 全能力自动化（新建/编辑 Writer/Calc/Impress/Draw、读写单元格与公式、表格、UNO 脚本、PDF 导出滤镜、文档元数据）时使用 lo26_uno 与 lo26_doc_info；基础 docx/pptx/xlsx 转换与渲染仍优先用内置 office skill 的 document_* 工具。"
---

# lo26-full：LibreOffice 26 完整版导出与 UNO 自动化

本 skill 指导你通过 `@local/dsh-lo26` 插件调用**独立安装的 LibreOffice 26 完整版 CLI 与 UNO 接口**（默认 `/opt/libreoffice26.8/program/soffice`，UNO Python `/opt/libreoffice26.8/program/python`），完成内置 office 工具做不到的格式导出、PDF 滤镜选项与全能力文档自动化。它不修改、不替换内置 office / office-kit / `dsoffice`。

> **⚠ UNO 安全警示**：`lo26_uno` 脚本**等同容器内代码执行**，仅运行可信脚本；调用方必须限制脚本来源（防提示注入/恶意脚本可读容器内文件）。端点仅绑定 `127.0.0.1` 随机端口或命名管道，绝不对外；每次调用独立临时 profile，超时强杀并清理。可用行配置 `lo26.unoEnabled=false` 一键关闭。

## 何时使用 / 不使用

使用 `lo26_export`：
- 需要导出 **html / epub / rtf / md** 等内置 `document_convert` 不支持的格式；
- 需要 **PDF/A（1/2/3）**、**Tagged PDF**、导出书签、嵌入标准字体、压缩图片分辨率等 PDF 滤镜选项；
- 需要 `csv / txt / docx / xlsx / pptx / odt / ods / odp` 等格式之间的通用转换（且内置工具不满足时）。

使用 `lo26_uno` / `lo26_doc_info`：
- 需要**新建或编辑** Writer/Calc/Impress/Draw 文档内容（段落、表格、单元格、公式、幻灯片）并另存/导出；
- 需要**读文档元数据**（标题/作者/页数/工作表/幻灯片/文本预览）——优先 `lo26_doc_info`（只读、免写脚本）；
- 需要 PDF **导入读取/页数/往返导出**或导出滤镜参数（FilterData）等 CLI 做不到的操作；
- 批量/循环处理、邮件合并等需要编程表达的场景。

优先使用内置 `office` skill 的 `document_convert` / `document_render` / `document_recalculate`：
- 基础 docx/pptx/xlsx → pdf 转换、xlsx → csv、表格重算、文档/PDF 渲染 PNG；
- 只需要看文档内容或验页时，用内置渲染链路。

不使用：
- 宏执行入口（本插件不提供 `macro:///` 宏工具；UNO 为独立能力）；
- 不可信来源的 UNO 脚本、UI 交互、联网操作；
- 表单/固定版式的高保真还原不做承诺；复杂版式请先试转再校验。

## 工具签名

### `lo26_probe`
参数：`{ refresh?: boolean }`
返回 JSON 文本：`available`、`version`、`sofficePath`、`features`（`formats`、`pdfFilterOptions`、`macroTool`）、`kit`（`dsofficePath`、`present`）。不可用时返回中文 `reason`。失败结果缓存 30 秒，`refresh: true` 强制重探。

### `lo26_export`
参数：
- `inputPath`（string，必填）：输入文件路径；必须存在且为普通文件，不超过 `maxInputBytes`；
- `outputPath`（string，必填）：输出文件路径；扩展名须与 `format` 一致；不得等于输入路径，已存在则拒绝覆盖；
- `format`（string，可选）：`pdf/html/epub/rtf/md/csv/txt/docx/xlsx/pptx/odt/ods/odp`，默认按输出扩展名；
- `pdfOptions`（object，可选，仅 `format=pdf`）：白名单键
  - `SelectPdfVersion`：1=PDF/A-1b、2=PDF/A-2b、3=PDF/A-3b；
  - `UseTaggedPDF`、`ExportBookmarks`、`EmbedStandardFonts`、`ReduceImageResolution`：布尔值；
- `timeoutMs`（number，可选）：单次超时（毫秒），不超过全局配置上限。

成功返回文本摘要（输出路径、输入、format、bytes、durationMs、version）；失败返回中文错误说明，不抛未捕获异常。

### `lo26_uno`（UNO/Python 自动化，容器内代码执行面）
参数：
- `script`（string，可选）：内联 Python/UNO 源码（≤ `unoMaxScriptBytes`）；
- `scriptPath`（string，可选）：工作区内 `.py` 文件路径（与 `script` **二选一**）；
- `args`（object，可选）：JSON 对象参数（序列化 ≤16KiB），经环境变量注入而非命令行；
- `timeoutMs`（number，可选）：不超过 `unoTimeoutMs`。

脚本可见环境变量：`LO26_UNO_ENDPOINT`（`uno:socket,host=127.0.0.1,port=…;urp;StarOffice.ComponentContext` 或 pipe 形式）、`LO26_ARGS` / `LO26_ARGS_FILE`、`LO26_WORKSPACE`、`LO26_TMPDIR`、`LO26_PROFILE`、`LO26_SOFFICE`。

返回单段 JSON 文本：`{ok, exitCode, durationMs, timedOut, stdout, stderr, truncated, endpointMode}`；失败含中文 `reason`。

### `lo26_doc_info`（只读元数据）
参数：`inputPath`（必填，工作区内）、`includeText?`（默认 true）、`maxTextChars?`（0–4000，默认 300）、`timeoutMs?`。
返回 JSON：`{ok, file, documentType(writer|calc|impress|draw|pdf|other), services, properties{title,author,subject,keywords,description,modifiedBy,creationDate,modificationDate}, writer{pageCount}, calc{sheetCount,sheetNames}, impress{slideCount}, pdf{pages}, textPreview{chars,text,truncated}}`。只读打开、不保存。

## UNO 配方（断网实测写法）

连接样板（脚本开头，轮询等 soffice 就绪，实测约 0.4s 可连）：
```python
import json, os, time, uno
local = uno.getComponentContext()
resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
ctx = None
for _ in range(150):
    try:
        ctx = resolver.resolve(os.environ["LO26_UNO_ENDPOINT"]); break
    except Exception:
        time.sleep(0.2)
assert ctx is not None, "无法连接 LO26_UNO_ENDPOINT"
desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
from com.sun.star.beans import PropertyValue
def prop(n, v):
    p = PropertyValue(); p.Name = n; p.Value = v; return p
args = json.loads(open(os.environ["LO26_ARGS_FILE"]).read() if os.environ.get("LO26_ARGS_FILE") else "{}")
```

1. **Writer 新建/编辑 → docx＋PDF**（实测 PASS）：`desktop.loadComponentFromURL("private:factory/swriter", "_blank", 0, (prop("Hidden", True),))`；`doc.getText()` 插入中文段落与 `com.sun.star.text.TextTable`（`initialize(2,2)`＋`getCellByName("A1").setString(...)`）；`doc.storeToURL(uno.systemPathToFileUrl(out), (prop("FilterName", "MS Word 2007 XML"), prop("Overwrite", True)))`；PDF 用 `writer_pdf_Export`；最后 `doc.close(True)`。
2. **Calc 读写/公式**（实测 PASS）：打开 xlsx（`Hidden=True, ReadOnly=False`）→ `sheet.getCellByPosition(col,row).setValue(10)` / `.setFormula("=SUM(A10:A11)")` → `doc.calculateAll()` → `getValue()/getString()` 读回 → `storeToURL` 滤镜 `Calc MS Excel 2007 XML`。
3. **Impress**：读取 `doc.getDrawPages().getCount()`（实测）；新建用 `private:factory/simpress`（参考写法，另存 `Impress MS PowerPoint 2007 XML`）。
4. **PDF 导出滤镜 FilterData**（实测 Tagged 生效）：`storeToURL` 传 `prop("FilterData", (prop("SelectPdfVersion", 1), prop("UseTaggedPDF", True)))`（按文档类型选 `writer/calc/impress/draw_pdf_Export`）。
5. **PDF 打开/页数/往返**：`loadComponentFromURL(url, "_blank", 0, (prop("Hidden", True), prop("FilterName", "draw_pdf_import")))` 可打开，但**当前镜像 vendor 未装 `libobasis26.8-extension-pdf-import`，实测（v25 真机）该滤镜回落为 Writer 文本导入**（`DrawingDocument` 服务=false，`getDrawPages` 是 Writer 绘图层，页数/内容不可信）；`lo26_doc_info` 对 .pdf 会返回 `documentType:"pdf_unimported"`＋`pdfNote`。需要真实 PDF 对象（页面操作/合并）时需先增装该扩展 deb。
6. **禁止**：对 PDF 导入文档 `insertNewByIndex` / `remove` 页——26.8.4.1 实测会导致 soffice 崩溃（URP bridge disposed）；PDF 表单域导出（含 `ExportFormFields=True` 新路径）仍未检出 `/AcroForm`（UNKNOWN），不要承诺表单填写/合并。
7. **邮件合并**：加载模板 → 循环替换/插入 → 逐份 `storeToURL`（思路，未实测）。
8. 优先 `lo26_doc_info` 取元数据，避免为此写 UNO 脚本。

## 示例

`inputPath`/`outputPath` 须位于会话工作区内（可用相对路径，或会话工作区内绝对路径；越界会被拒绝）。

docx → html：
```json
{"inputPath": "报告.docx", "outputPath": "报告.html"}
```

docx → PDF/A-2b + Tagged PDF：
```json
{"inputPath": "报告.docx", "outputPath": "报告-pdfa2b.pdf", "format": "pdf",
 "pdfOptions": {"SelectPdfVersion": 2, "UseTaggedPDF": true}}
```

xlsx → csv：
```json
{"inputPath": "数据.xlsx", "outputPath": "数据.csv"}
```

pptx → pdf：
```json
{"inputPath": "幻灯片.pptx", "outputPath": "幻灯片.pdf"}
```

## 限制

- `lo26_export` 单文件一对一转换（无批量）；每次调用使用独立临时 profile，结束后清理；
- 单次转换/UNO 调用超时后可终止进程组；并发上限由插件配置（默认 1，导出与 UNO 共享队列）；
- `lo26_uno` 有脚本大小上限（默认 64KiB）、输出截断（默认每流 1MiB）、总超时（默认 60s）；`args` ≤16KiB；
- 不提供宏执行工具、无 UI、无网络（`--network none` 下全部可用）；
- 输出文件不允许覆盖已存在路径，请换新文件名或在调用前自行处理旧文件；
- 输出大小受 `maxOutputBytes` 限制，超限会删除输出并报错；
- 表单控件、强制分页精细版式等不保证与原始办公软件渲染完全一致；**PDF 页面增删与表单导出在 26.8.4.1 实测崩溃/无效，勿承诺**。

## 排障

1. 先调 `lo26_probe`（必要时 `refresh: true`）确认 `available`、`version` 与 `python.available/importOk`；
2. 返回“未找到 LibreOffice 26 可执行文件”时：确认面板镜像含 `/opt/libreoffice26.8`，或通过行配置 `lo26.sofficePath` / 环境变量 `SM75_LO26_SOFFICE` 指定启动器路径；
3. 返回“未找到 UNO Python”或 `python.importOk=false` 时：确认镜像为 v25+（含 pyuno），或配置 `lo26.pythonPath` / `SM75_LO26_PYTHON`；
4. 返回“UNO 已禁用”时：行配置 `lo26.unoEnabled` 打开；
5. 返回“不支持的输出格式 / 不支持的 pdfOptions 键”时：核对白名单键与取值；
6. 返回“输出文件已存在，拒绝覆盖”时：更换 `outputPath`；
7. 返回“转换超时 / UNO 执行超时”时：缩小文档或调大 `timeoutMs`/`unoTimeoutMs`（上限 600000）；
8. UNO 脚本非零退出时：看返回 JSON 的 `stderr` 尾与 `reason`，先在脚本里 `print` 中间量定位。

## 边界

- **不修改内置 office / office-kit / `dsoffice`**，不写入 `/usr/bin/soffice`，不改 `PATH`；
- 仅调用独立安装的 LibreOffice 26，不触碰内置 kit 引擎。
