# SQL 页面 vendor 包（离线可用，2026-12-28）

SQL 页 `sql_benchmark.html` 原通过 `https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm`
加载 DuckDB-Wasm（其 +esm 由 CDN 解析出 3 个传递依赖）。断网容器不可达 CDN，故把 4 个 npm 官方包
**原样**落到本目录，页面以 `<script type="importmap">` ＋相对路径引用（无任何 CDN 外链）。
DuckDB 的 wasm/worker 4 件早已在 `extensions/sql/wasm/`（与 npm 包 `dist/` 逐字节相同，sha 见下）。

## 包版本 / 来源 / 许可

| 目录 | 包与版本 | 许可 | 来源（npm 官方 tarball） | tarball sha256 |
|---|---|---|---|---|
| `duckdb-wasm/` | `@duckdb/duckdb-wasm@1.32.0` | MIT（package.json `license`；npm 包未附独立 LICENSE 文件，随带 `package.json`） | `https://registry.npmjs.org/@duckdb/duckdb-wasm/-/duckdb-wasm-1.32.0.tgz` | `13c29d80888b795cb493b281685d3d3e1738db2fad50d419e2884c6585789722` |
| `apache-arrow/` | `apache-arrow@17.0.0` | Apache-2.0（附 `LICENSE.txt`、`NOTICE.txt`） | `https://registry.npmjs.org/apache-arrow/-/apache-arrow-17.0.0.tgz` | `3517f9ef256e9e5bf819f92652028545131660784c68818604e9025ec643b317` |
| `tslib/` | `tslib@2.6.3` | 0BSD（附 `LICENSE.txt`、`CopyrightNotice.txt`） | `https://registry.npmjs.org/tslib/-/tslib-2.6.3.tgz` | `a98498d6cd1a4e935ecc8e1687754c7da833980c247a913ca29f610a191d0a00` |
| `flatbuffers/` | `flatbuffers@24.3.25` | Apache-2.0（附 `LICENSE`） | `https://registry.npmjs.org/flatbuffers/-/flatbuffers-24.3.25.tgz` | `ac17c94fbd2afbb44ed847da86b40fc88da01b08969f2fb0e9ba02169fa23055` |

版本口径：`duckdb-wasm@1.32.0` 为页面原引用版本；`apache-arrow@17.0.0` 为原 CDN `+esm` 解析版本
（duckdb-wasm 依赖 `^17.0.0`）；`tslib@2.6.3`、`flatbuffers@24.3.25` 为原 CDN `+esm` 解析的传递依赖版本
（apache-arrow 依赖 `^2.6.2` / `^24.3.25`）。

## 落地文件（npm 包原文件，未改内容）

- `duckdb-wasm/duckdb-browser.mjs`（npm 包 `dist/duckdb-browser.mjs`）＋ `duckdb-wasm/package.json`。
  该 ESM 入口仅裸导入 `apache-arrow`（由 importmap 指到 `./vendor/apache-arrow/Arrow.dom.mjs`）。
  文件内仍保留 `getJsDelivrBundles()` 库函数里的 CDN 字符串常量（该函数未被页面调用；页面显式传入本地
  `DUCKDB_BUNDLES` 指向 `wasm/duckdb-{mvp,eh}.wasm` 与 `wasm/duckdb-browser-{mvp,eh}.worker.js`）。
- `apache-arrow/`：从 `Arrow.dom.mjs` 出发的 ESM 依赖闭包 **129 个 `.mjs`**（保持 npm 包内相对路径）＋
  `LICENSE.txt`、`NOTICE.txt`。闭包内裸导入仅 `tslib`、`flatbuffers`（分别由 importmap 指向
  `./vendor/tslib/tslib.es6.mjs`、`./vendor/flatbuffers/flatbuffers.js`），无 `node:` 导入。
- `tslib/tslib.es6.mjs`（npm 包 `exports["."].import` 默认 ESM 入口）＋许可两件。
- `flatbuffers/`：npm 包 `mjs/` 下全部 **17 个 `.js`** ESM 源文件（含 `flexbuffers/` 子目录，保持相对路径）＋ `LICENSE`。

## 文件指纹

- 全量 154 个文件 sha256 见同目录 `FILES.sha256`（`sha256sum -c FILES.sha256` 可验，需在本目录执行）。
- 关键文件：

| 文件 | sha256 |
|---|---|
| `duckdb-wasm/duckdb-browser.mjs` | `4f8c0bb3c23d1ec457a451cc27418597b9a40dd772cceacc436a2cb7b9a49c18` |
| `apache-arrow/Arrow.dom.mjs` | `3adf2151ab5309c73119cd8fdc18379b93c1b47593e515dc232160e7dd4dfad3` |
| `tslib/tslib.es6.mjs` | `6b3a9ed3f0b2f46d03613639ccf070c22b71c0b45d0bc8801fb4a14bebf34564` |
| `flatbuffers/flatbuffers.js` | `db9cda7751832e00abec7d2e2e6ec39b06c0bdf1fe7dd9cdf5a8e4edf0bd8958` |
| `FILES.sha256` | `b92f8ba538ae2d15b3e0ef39ea070cf2ea8c99ee4c5a7ef795ca5f88bfea436d` |
| `wasm/duckdb-mvp.wasm`（既有，与 npm `dist` 同 sha） | `45d72a81fba8e57693d890da837c7041310e385e75619a8559839b15388dfe97` |
| `wasm/duckdb-eh.wasm`（既有） | `4c221bfa59c11f24dbd750e70c90b9252eca6eec5633936e6a2ec766e55fd879` |
| `wasm/duckdb-browser-mvp.worker.js`（既有） | `b0387027f174e2b60c2d5cfa31cecca9b89d8a9762346b6449a784cd1c4dde3c` |
| `wasm/duckdb-browser-eh.worker.js`（既有） | `f8ab72b6b90b3ad83077d47426d4a99d5d9a4c7e07cba1a2be37d655adc7c1ab` |

## 引用方式（`sql_benchmark.html`）

```html
<script type="importmap">
{
  "imports": {
    "apache-arrow": "./vendor/apache-arrow/Arrow.dom.mjs",
    "tslib": "./vendor/tslib/tslib.es6.mjs",
    "flatbuffers": "./vendor/flatbuffers/flatbuffers.js"
  }
}
</script>
<script type="module">
  import * as duckdb from "./vendor/duckdb-wasm/duckdb-browser.mjs";
```

静态服务由 `run_server.py`（`SimpleHTTPRequestHandler`）按目录原样提供：`/bench-app/sql/vendor/...`；
容器 Python 3.11 的 mimetypes 已覆盖 `.mjs`/`.js`→`text/javascript`、`.wasm`→`application/wasm`。
换包版本时同步更新本表、`FILES.sha256`、`manifest.json` 的 `sql_benchmark.html` sha 与
`console/test/panel-housekeeping.test.mjs` 的钉值。
