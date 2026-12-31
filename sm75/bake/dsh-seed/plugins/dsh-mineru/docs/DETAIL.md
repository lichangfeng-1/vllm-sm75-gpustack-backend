# MinerU 文档解析插件

使用局域网内自建的 [MinerU](https://github.com/opendatalab/MinerU) 服务（V1 Router）解析 PDF 和文档，提取文本、表格、公式和结构为 Markdown。数据不出内网，复用本地 GPU。

## 功能

- **mineru_parse**：解析本地文件或 http(s) URL，返回 Markdown（图片链接已重写为本地落盘路径），并把完整结果保存到磁盘
- **mineru_status**：查询解析任务状态
- **mineru_cancel**：取消正在运行的解析任务

### mineru_parse 参数

| 参数 | 说明 |
|------|------|
| file | 本地文件路径或 http(s) URL（必填） |
| tier | flash / basic / standard（默认）/ advanced；原生文档（Word/PPT 等）始终用 flash |
| ocr_mode | auto（默认）/ txt（仅文本）/ ocr（强制 OCR） |
| page_range | 页码范围，1 起始含端点，如 "1-5,8,r3-r1"；留空为全部页 |
| output_formats | default（markdown+图片，默认）/ docx / html / latex |
| save_dir | 覆盖结果保存目录（默认为配置的 outputDir） |

### 结果落盘

每次解析在 `<outputDir>/<文件名>-<task_id>/` 下生成：

- `markdown.md`：完整 Markdown
- `images/`：图片（返回的 Markdown 中图片链接已重写为本地绝对路径，可直接查看）
- `document.docx` / `document.html` / `document.tex`：按 output_formats 生成
- `middle_json.json` / `structured_content.json`：结构化数据（含 bbox）

返回内容头部包含 tier、耗时、parser 版本、任务 ID、保存路径、产物列表和图片数量，正文为完整 Markdown。

## 配置

| 配置项 | 说明 | 默认 |
|--------|------|------|
| apiUrl | MinerU 服务地址 | http://example.test:8000 |
| timeout | 等待任务完成的最长时间（毫秒） | 600000 |
| requestTimeout | 单个 HTTP 请求超时（毫秒） | 60000 |
| outputDir | 结果保存目录 | 插件默认值（系统临时目录下的 mineru-results） |

## 解析层级（Tier）

| Tier | 说明 |
|------|------|
| flash | 快速文本提取（原生文档始终用此档） |
| basic | 轻量模型基础解析 |
| standard | 标准解析，GPU 模型，适用于大多数文档（默认） |
| advanced | 高级解析 |

## 使用示例

### 解析本地 PDF

```
解析 /path/to/document.pdf
```

### 解析远程 URL

```
解析这篇论文 https://arxiv.org/pdf/2509.22186
```

### 指定页码范围

```
解析 document.pdf 的第 1-5 页
```

## 注意事项

- 需要可访问的局域网 MinerU 服务（默认 example.test:8000），数据不出内网
- 支持本地文件与 http(s) URL 两种输入
- 大文档解析可能较慢，完整结果会落盘，Markdown 中图片链接指向本地文件
- 解析产物默认保存在 outputDir，可用 save_dir 参数或配置项覆盖