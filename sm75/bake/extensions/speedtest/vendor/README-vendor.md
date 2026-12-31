# speedtest vendor 本地化脚本（I3，PANEL-v27 2026-12-28）

断网可用（原 3 处 `cdn.jsdelivr.net` 外联改引本目录；由 llm_test_backend.py `/vendor/{name}` 白名单路由同源供给）。

| 文件 | 包 | 版本 | 许可 | 上游源 | SHA256 |
|---|---|---|---|---|---|
| chart.umd.min.js | chart.js | 4.4.1 | MIT | https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js | d2af8974e95271638772e9e9524db5b9a6f58d6ec2d5d781400447b4a31c681e |
| html2canvas.min.js | html2canvas | 1.4.1 | MIT | https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js | e87e550794322e574a1fda0c1549a3c70dae5a93d9113417a429016838eab8cb |

引用点（均为相对 `vendor/…`）：
- LLM_Speed_Test_v3_Python_Backend.html `<head>` 两脚本（chart.js＋html2canvas）
- LLM_Speed_Test_v3_Leaderboard.html `#chartJsCdn`（async＋onload/onerror 回调保留）

获取方式：`curl -fsSL` 直连 jsDelivr（2026-12-28 本机下载，sha 即上表）。许可原文见各上游仓（MIT）。
