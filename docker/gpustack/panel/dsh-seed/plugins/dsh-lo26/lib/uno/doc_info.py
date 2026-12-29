#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dsh-lo26 内置只读文档元数据检查（lo26_doc_info）。

由插件 runner 以 UNO 端点环境注入方式执行（非用户脚本入口）：
  LO26_UNO_ENDPOINT  uno:socket/pipe 连接串（插件注入，仅回环/管道）
  LO26_ARGS_FILE     JSON 参数文件（inputPath/includeText/maxTextChars）
只读打开（Hidden/ReadOnly，PDF 用 draw_pdf_import），不保存不回写，finally close(True)。
输出：stdout 单行 JSON（ok=false 时带中文 reason，退出码 0；异常由 runner 侧兜底）。
"""
import json
import os
import sys
import time
import traceback

import uno


def make_prop(name, value):
    from com.sun.star.beans import PropertyValue
    p = PropertyValue()
    p.Name = name
    p.Value = value
    return p


def connect(endpoint, deadline_s):
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext(
        "com.sun.star.bridge.UnoUrlResolver", local)
    last = None
    while time.time() < deadline_s:
        try:
            return resolver.resolve(endpoint)
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.2)
    raise RuntimeError("UNO 连接超时：%r" % (last,))


def dt_to_str(value):
    """com.sun.star.util.DateTime → 'YYYY-MM-DD HH:MM:SS'；不可解析返回 None。"""
    try:
        if value is None:
            return None
        year = getattr(value, "Year", 0)
        if not year:
            return None
        return "%04d-%02d-%02d %02d:%02d:%02d" % (
            year, getattr(value, "Month", 0) or 0, getattr(value, "Day", 0) or 0,
            getattr(value, "Hours", 0) or 0, getattr(value, "Minutes", 0) or 0,
            getattr(value, "Seconds", 0) or 0)
    except Exception:  # noqa: BLE001
        return None


def seq_to_list(value, limit=20):
    try:
        if value is None:
            return []
        items = []
        for i in range(min(len(value), limit)):
            items.append(str(value[i]))
        return items
    except Exception:  # noqa: BLE001
        return []


def main():
    args_file = os.environ.get("LO26_ARGS_FILE", "")
    raw = os.environ.get("LO26_ARGS", "{}")
    try:
        if args_file and os.path.isfile(args_file):
            with open(args_file, "r", encoding="utf-8") as fh:
                raw = fh.read()
        args = json.loads(raw or "{}")
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "reason": "参数 JSON 解析失败：%s" % exc}, ensure_ascii=False))
        return 0

    input_path = args.get("inputPath") or ""
    include_text = args.get("includeText", True)
    try:
        max_text_chars = int(args.get("maxTextChars", 300))
    except Exception:  # noqa: BLE001
        max_text_chars = 300
    if max_text_chars < 0:
        max_text_chars = 0
    if max_text_chars > 4000:
        max_text_chars = 4000

    out = {"ok": False, "file": {"path": input_path}}
    if not input_path or not os.path.isfile(input_path):
        out["reason"] = "输入文件不存在或不是普通文件：%s" % input_path
        print(json.dumps(out, ensure_ascii=False))
        return 0
    try:
        out["file"]["bytes"] = os.path.getsize(input_path)
        out["file"]["ext"] = os.path.splitext(input_path)[1].lower().lstrip(".")
    except Exception:  # noqa: BLE001
        pass

    deadline = time.time() + float(os.environ.get("LO26_UNO_CONNECT_DEADLINE_S", "25"))
    endpoint = os.environ.get("LO26_UNO_ENDPOINT", "")
    if not endpoint:
        out["reason"] = "缺少 LO26_UNO_ENDPOINT（应由 lo26_doc_info runner 注入）"
        print(json.dumps(out, ensure_ascii=False))
        return 0

    doc = None
    try:
        ctx = connect(endpoint, deadline)
        desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
        url = uno.systemPathToFileUrl(input_path)
        props = [make_prop("Hidden", True), make_prop("ReadOnly", True)]
        is_pdf = out["file"].get("ext") == "pdf"
        if is_pdf:
            props.append(make_prop("FilterName", "draw_pdf_import"))
        doc = desktop.loadComponentFromURL(url, "_blank", 0, tuple(props))
        if doc is None:
            out["reason"] = "无法打开文档（类型识别失败或文件损坏/加密）：%s" % input_path
            print(json.dumps(out, ensure_ascii=False))
            return 0

        services = []
        for svc, label in (
            ("com.sun.star.sheet.SpreadsheetDocument", "calc"),
            ("com.sun.star.presentation.PresentationDocument", "impress"),
            ("com.sun.star.drawing.DrawingDocument", "draw"),
            ("com.sun.star.text.TextDocument", "writer"),
        ):
            try:
                if doc.supportsService(svc):
                    services.append(svc)
            except Exception:  # noqa: BLE001
                pass
        out["services"] = services
        # v25 真机诊断：vendor 集合未含 libobasis26.8-extension-pdf-import，
        # FilterName=draw_pdf_import 会被忽略并回落为 Writer 文本导入（supportsService
        # text=true/drawing=false，getDrawPages 为 Writer 内嵌绘图层，页数/预览不可信）。
        # 故 PDF 文件按 drawing 服务判定真实导入；未生效时如实标注并关闭文本预览。
        draw_real = "com.sun.star.drawing.DrawingDocument" in services
        if is_pdf:
            out["documentType"] = "pdf" if draw_real else "pdf_unimported"
            if not draw_real:
                out["pdfNote"] = "PDF 导入滤镜未生效（未装 libobasis26.8-extension-pdf-import），当前为文本兜底打开；页数与文本预览不可信，未提供"
        elif "com.sun.star.sheet.SpreadsheetDocument" in services:
            out["documentType"] = "calc"
        elif "com.sun.star.presentation.PresentationDocument" in services:
            out["documentType"] = "impress"
        elif draw_real:
            out["documentType"] = "draw"
        elif "com.sun.star.text.TextDocument" in services:
            out["documentType"] = "writer"
        else:
            out["documentType"] = "other"

        props_info = {}
        try:
            dp = doc.getDocumentProperties()
            props_info = {
                "title": str(dp.Title or ""),
                "author": str(dp.Author or ""),
                "subject": str(dp.Subject or ""),
                "keywords": seq_to_list(dp.Keywords),
                "description": str(dp.Description or ""),
                "modifiedBy": str(dp.ModifiedBy or ""),
                "creationDate": dt_to_str(dp.CreationDate),
                "modificationDate": dt_to_str(dp.ModificationDate),
            }
        except Exception:  # noqa: BLE001
            try:
                props_info = {
                    "title": str(getattr(doc, "Title", "") or ""),
                    "author": str(getattr(doc, "Author", "") or ""),
                }
            except Exception:  # noqa: BLE001
                props_info = {}
        out["properties"] = props_info

        if out["documentType"] in ("writer",):
            try:
                out["writer"] = {"pageCount": int(doc.getCurrentController().getPropertyValue("PageCount"))}
            except Exception:  # noqa: BLE001
                out["writer"] = {}
            text = ""
            try:
                text = doc.getText().getString()
            except Exception:  # noqa: BLE001
                text = ""
            if include_text and max_text_chars > 0:
                out["textPreview"] = {
                    "chars": len(text),
                    "text": text[:max_text_chars],
                    "truncated": len(text) > max_text_chars,
                }
        elif out["documentType"] == "calc":
            try:
                sheets = doc.getSheets()
                names = []
                for i in range(min(sheets.getCount(), 50)):
                    names.append(str(sheets.getByIndex(i).getName()))
                out["calc"] = {"sheetCount": sheets.getCount(), "sheetNames": names}
            except Exception:  # noqa: BLE001
                out["calc"] = {}
        elif out["documentType"] == "impress":
            try:
                out["impress"] = {"slideCount": int(doc.getDrawPages().getCount())}
            except Exception:  # noqa: BLE001
                out["impress"] = {}
        if out["documentType"] == "pdf" or (draw_real and out["documentType"] in ("draw",)):
            try:
                out["pdf"] = {"pages": int(doc.getDrawPages().getCount())}
            except Exception:  # noqa: BLE001
                pass

        out["ok"] = True
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except Exception as exc:  # noqa: BLE001
        out["reason"] = "读取文档元数据失败：%s" % exc
        out["tracebackTail"] = traceback.format_exc()[-600:]
        print(json.dumps(out, ensure_ascii=False))
        return 0
    finally:
        if doc is not None:
            try:
                doc.close(True)
            except Exception:  # noqa: BLE001
                pass


if __name__ == "__main__":
    sys.exit(main())
