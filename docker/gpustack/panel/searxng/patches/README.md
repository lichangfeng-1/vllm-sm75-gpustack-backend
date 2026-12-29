# SearXNG 中文三引擎补丁（baidu / sogou / quark）

> 落档：2026-12-27；上游基线 SearXNG HEAD `34c191342322802232b0769e07c3bf5c48e22a93`（2026-12-26，无 tag）。
> 对应镜像：`sm75-searxng:2026.12.26-34c1913-cnfix1`（旧 tag `sm75-searxng:2026.12.26-34c1913` 保留不动）。

## 来源

- 补丁原始版本：`deploy-v4`（2026-11-15 验证版，本地移植）。
- 本地 orig/deploy-v4 与上游基线 `34c1913` 逐字节比对后移植（原始目录不随仓）。
- 基线校验：`orig` 三文件与最新上游 `34c1913` 的 `searx/engines/{baidu,sogou,quark}.py` **sha256 逐字节相同**（2026-12-27 实算），因此 deploy-v4 三文件可直接覆盖移植。

## 文件与 sha256

| 文件 | 补丁 | 原版（orig / 上游 34c1913）sha256 | 补丁后（deploy-v4）sha256 |
|---|---|---|---|
| `searx/engines/baidu.py` | `0001-baidu-general-cookies-html.patch`（177 diff 行） | `0c4ed6933d7b88a060c14aff5fc8d9436706c43fe1a8e25c00d3e479ae836729` | `eef98d561b53aec8e8239b2c48ac231cddb5cf8146baf769b5f941e3634fe7b7` |
| `searx/engines/sogou.py` | `0002-sogou-location-header.patch`（19 diff 行） | `480bfe2e9c2a17b0c8b04496c92dc480d3921664b94d1def23db3c59546c52d6` | `9ba6918a939efd77d8b47e7728a71af0676c58bafdb3daeb1d058b893a27b3ac` |
| `searx/engines/quark.py` | `0003-quark-html-text-url-filter.patch`（186 diff 行） | `7bd999240af93e21f45d176d8419b48d9d0723cbd4ae71fdfaf1c6f11ca365e9` | `cbb7ab564ffc0b8f727453c710b42d6f6cd7c6943f37bf4edb85de9be6f3f2e8` |

## 补丁内容

- **baidu**：general 支首页 cookie 预热（`EngineCache` 1h）＋ `GENERAL_HEADERS`（Chrome UA / `Accept-Language: zh-CN` / `Accept: text/html`）＋ 去掉 `tn: json` 改为 HTML 解析；images/it 支保留。
- **sogou**：用 `Location` 响应头替代 httpx 的 `next_request`（curl_cffi 响应对象无该属性），3xx（301/302/303/307/308）且 Location 含 `/antispider` 或 `/captcha` 判为验证码，抛 `SearxEngineCaptchaException`（退避、不崩溃）。
- **quark**：新增 `_html_text()` 统一收敛 `str` / `dict.content` / 其他为空串；结果过滤无 `url` 项；各 parser 改用 `_html_text`。

## 上游现状（2026-12-27 查证）

- **sogou**：上游 PR **#7097** `[fix] sogou: crash on robot check redirect`（open，2026-12-27，Closes #6797）——思路相同（用 `Location` 头替代 `next_request`）；旧补丁另覆盖 `/captcha` 与 301/303/307/308 状态码，暂以本地补丁为准，待 PR 合入后可评估切换上游实现。
  - https://github.com/searxng/searxng/pull/7097
  - https://github.com/searxng/searxng/issues/6797
- **baidu / quark**：上游无对应 fix（2026-12-27 搜索无命中；baidu 旧 PR 已合入当前基线，但未覆盖本回归），暂无上游补丁可替代。

## 应用方法

在 SearXNG 源码根目录（含 `searx/engines/`）逐条应用：

```bash
for p in 0001-*.patch 0002-*.patch 0003-*.patch; do patch -p1 < "$p"; done
```

- 补丁以统一 diff 相对路径 `a/searx/engines/…`、`b/searx/engines/…` 生成，基线为上游 `34c1913`（与 orig 相同）。
- 已用 `patch -p1 --dry-run` 验证可干净应用，且 `patch -p1` 应用后三文件与 deploy-v4 逐字节一致（sha 上表）。
- 注意：Windows 上 `git apply` 在 `core.autocrlf` 生效时可能改写行尾导致 sha 不一致；请用 `patch -p1` 或直接以 deploy-v4 三文件覆盖。
- 本目录 `SHA256SUMS` 为补丁文件与本文档清单，校验：`sha256sum -c SHA256SUMS`。

## 留办

- 离线构建脚本与离线包中的 SearXNG 源码 tar 按面板离线流程同步（历史注记）。
