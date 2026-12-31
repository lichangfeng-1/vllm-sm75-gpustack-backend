# 上游取件与推送（GitHub 域级差异、Data API、限流与编码坑）

> 沉淀日期：2026-12-16（8×T10 SM75 线一天内实测）。适用：从 GitHub 拉源码/发行物、向 GitHub 推送仓内容、任何"网络时好时坏"的取件场景。

## 一、GitHub 域级差异（同一天实测）

| 域/通道 | 状态 | 用途 |
|---|---|---|
| `objects.githubusercontent.com`（Release 资产下载） | **稳**（数小时不断流） | 大文件发行物首选 |
| `api.github.com` | 稳（除被限流时） | 树清单、blob 分批、Data API 推送 |
| `raw.githubusercontent.com` | **不稳**：并发越高越被 CDN 掐（24 路连发→`Recv failure: Connection was reset`；8 路仍停滞） | 不用于整树批量 |
| `codeload.github.com`（tarball/zip） | 断流且**不支持 Range（HTTP 33）断点续传**——断在 74MB 只能从头再来 | 小包可试，大包别赌 |
| `github.com` git 协议 | 可僵死：`git clone` 网络挂起时**无内建超时**（必须外层 `timeout 240` 包裹重试环） | 配 5 轮 timeout 重试 |

## 二、整树取件的终解：api blobs 分批

- 流程：`gh api repos/{o}/{r}/git/trees/{ref}?recursive=1` 取树（含每 blob 的 sha）→ 逐 blob `gh api repos/{o}/{r}/git/blobs/{sha}`（base64 解码落盘）。
- **并发 ≤8 起步、遇限流降 3**；已存在文件跳过（天然断点续跑）。
- **两个必踩坑**：
  1. **abuse 限流 403 会伪装成满额度**：`rate_limit` 端点可能仍显示 `remaining=5000`，但实际请求返回 `API rate limit exceeded for user ID …`（HTTP 403）。判据只看真实请求响应，不信 quota 端点。
  2. **空 blob 判定**：0 字节文件返回 `content: ""`——用 `if d is not None and 'content' in d` 判定，`if d.get('content')` 会把空文件误判为失败。
- **中文路径绝不经 bash→python argv 传递**（GBK 误解 UTF-8 → 生成乱码目录把几千文件吞进去，事后要合并）。做法：先 `cd` 进中文目录，再传相对路径 `.`；或落盘脚本内写死 UTF-8 字符串。

## 三、推送：Data API（git 端点瞬断时）

- 判远端一律 `gh api`（commits/ref 读回）＋ `git ls-remote` 双证。
- **增量推送**：只对改动文件建 blob → `create tree`（`base_tree`=远端当前 tree）→ `create commit`（parent=远端 HEAD）→ `PATCH refs/heads/main`（`force:false`）。大量新增时**复用既有 blob**（内容寻址：同 sha 免重传——本例 451 件复用、仅传 1.29MB）。
- **删除面不能用 base_tree**：tree 必须**全量列出**保留文件（squash 全树，606 entries 一次建）。
- 推送前 `git ls-files` 列清单**必须 `-z`**（中文文件名会被引号转义成 `"\346…"` 形态，直接拼路径报 Invalid argument）。
- 图片等二进制走 `content: base64, encoding: base64`；文本直接 UTF-8。
- 恢复后正常 `git push` 自然归并；本地与远端分叉时 `fetch → reset --soft <远端sha> → 重新 commit`（工作树不动、树等值断言后再推）。

## 四、疑似限流/卡死的判别次序

1. 看真实 API 响应体（403 文本）而不是 quota 端点数字；
2. 看进程状态：脚本里 `subprocess.run` 一律加 `timeout=45`，否则网络挂起＝任务永久僵死（日志停在某个 PROGRESS 不动是多线程并发时的典型症状）；
3. 限流恢复用「间隔重试循环」（每 90s 一轮、并发 3、文件数达标即停），不无限连发。
