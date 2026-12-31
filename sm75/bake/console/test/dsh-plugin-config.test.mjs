// Q81 阶段②：两插件 Host Config（volatile/secret）+ 浏览器 client.js（plugins.row.config）+ tgz 契约。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const pluginsDir = path.join(seedDir, "plugins");
const pkgDir = path.join(seedDir, "plugins-pkg");

const PLUGINS = [
  {
    dir: "dsh-firecrawl",
    pkg: "@local/dsh-firecrawl",
    version: "1.3.0",
    oldVersion: "1.2.0",
    rowId: "firecrawl",
    ns: "firecrawl",
    hookName: "firecrawlCard",
    hookProp: "useFirecrawlCard",
    hasSecret: true,
    fields: ["apiUrl", "timeout", "crawlTimeout", "pollInterval", "maxSnippetChars"],
    numericCount: 4,
  },
  {
    dir: "dsh-mineru",
    pkg: "@local/dsh-mineru",
    version: "1.1.0",
    oldVersion: "1.0.0",
    rowId: "mineru",
    ns: "mineru",
    hookName: "mineruCard",
    hookProp: "useMineruCard",
    hasSecret: false,
    fields: ["apiUrl", "timeout", "requestTimeout", "outputDir"],
    numericCount: 2,
  },
];

const manifestOf = (def) => JSON.parse(fs.readFileSync(path.join(pluginsDir, def.dir, "package.json"), "utf8"));
const sourceOf = (def, file) => fs.readFileSync(path.join(pluginsDir, def.dir, file), "utf8");

function readTarGz(file) {
  const buf = zlib.gunzipSync(fs.readFileSync(file));
  const entries = new Map();
  let off = 0;
  while (off + 512 <= buf.length) {
    const hdr = buf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const name = hdr.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const size = parseInt(hdr.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim() || "0", 8);
    const type = hdr[156];
    const dataStart = off + 512;
    if (type === 0 || type === 48) entries.set(name, buf.subarray(dataStart, dataStart + size));
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function loadClient(def) {
  const src = sourceOf(def, "client.js");
  let entry;
  const sandbox = { window: { __ModuleLoader__: { load(e) { entry = e; } } } };
  vm.runInNewContext(src, sandbox, { filename: `${def.dir}/client.js` });
  assert.ok(entry, "client.js 必须调用 window.__ModuleLoader__.load");
  assert.equal(entry.id, def.pkg, "模块 id 应为包名");
  assert.equal(typeof entry.factory, "function");

  const modelCalls = [];
  const actionsCalls = [];
  const setCalls = [];
  const prim = {
    SettingsForm: function SettingsForm() {},
    SettingsValueField: function SettingsValueField() {},
    SettingsSecretField: function SettingsSecretField() {},
    SettingsFormModel: class FakeFormModel {
      constructor(scope, specs, secrets = []) {
        modelCalls.push({ scope, specs, secrets });
      }
      bind(project) {
        this.project = project;
        return { getSnapshot: () => project(), subscribe: () => () => {} };
      }
      shell() {
        return { available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false };
      }
      field(name) {
        return { text: `text:${name}`, overridden: false, invalid: false };
      }
      actions() {
        return {
          edit: (f, text) => actionsCalls.push(["edit", f, text]),
          resetField: (f) => actionsCalls.push(["resetField", f]),
          save: () => actionsCalls.push(["save"]),
          discard: () => actionsCalls.push(["discard"]),
        };
      }
      dispose() {
        actionsCalls.push(["dispose"]);
      }
    },
    settingsTextField: (field) => ({ kind: "text", field }),
    settingsNumberField: (field) => ({ kind: "number", field }),
  };
  const requireStub = (id) => {
    if (id === "react/jsx-runtime") {
      return {
        jsx: (type, props) => ({ type, props }),
        jsxs: (type, props) => ({ type, props }),
      };
    }
    if (id === "react") return {};
    if (id === "@deepseek-ai/dsh-client-ui-primitives/client") return prim;
    throw new Error(`unexpected require: ${id}`);
  };
  const mod = entry.factory(requireStub);
  return { mod, prim, modelCalls, actionsCalls, setCalls };
}

test("package.json 契约：版本 1.3.0/1.1.0、exports ./client、dsh.client、schemastery peer", () => {
  for (const def of PLUGINS) {
    const manifest = manifestOf(def);
    assert.equal(manifest.name, def.pkg);
    assert.equal(manifest.version, def.version, `${def.dir} 版本`);
    assert.equal(manifest.exports["."], "./index.js");
    assert.equal(manifest.exports["./client"], "./client.js", "exports 增加 ./client");
    assert.ok(manifest.files.includes("client.js"), "files 含 client.js");
    assert.ok(manifest.files.includes("index.js"));
    assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml", "保留 dsh.bundle.patch");
    assert.equal(manifest.dsh?.client?.platform, "web");
    assert.deepEqual(manifest.dsh?.client?.inject, [
      "@deepseek-ai/dsh-client-locale",
      "@deepseek-ai/dsh-client-ui-settings",
      "@deepseek-ai/dsh-client-ui-plugin-manager",
    ]);
    assert.equal(manifest.peerDependencies?.["@deepseek-ai/dsh-tools"], "0.3.0-rc.4");
    assert.equal(manifest.peerDependencies?.["@deepseek-ai/schemastery"], "~3.20.1");
  }
  const fc = manifestOf(PLUGINS[0]);
  const mn = manifestOf(PLUGINS[1]);
  assert.equal(fc.engines?.dsh, "^0.3.0-rc.4", "firecrawl engines.dsh 保持");
  assert.equal(mn.engines, undefined, "mineru 不新增 engines");
});

test("Host index.js：Config schema（volatile/secret/默认值）+ 按调用读配置 + env 兜底", () => {
  const fc = sourceOf(PLUGINS[0], "index.js");
  assert.ok(fc.includes("import z from '@deepseek-ai/schemastery'"));
  assert.ok(fc.includes("export const Config = z.object({"));
  for (const field of ["apiUrl", "timeout", "crawlTimeout", "pollInterval", "maxSnippetChars"]) {
    assert.match(fc, new RegExp(`${field}: z\\.(?:string|number)\\([^\\n]*\\.volatile\\(\\)`), `${field} 应为 volatile`);
  }
  assert.match(fc, /apiKey: z\.string\(\)\.role\('secret'\)\.volatile\(\)/);
  assert.match(fc, /providerId: z\.string\(\)\.default\('firecrawl'\),/, "providerId 非 volatile");
  assert.ok(fc.includes(".default(30000)") && fc.includes(".default(120000)") && fc.includes(".default(2000)") && fc.includes(".default(600)"));
  assert.ok(fc.includes("function uv(value)"));
  assert.ok(fc.includes("normalizeApiUrl(uv(source.apiUrl)) || normalizeApiUrl(env('FIRECRAWL_URL')) || ''"), "row > env");
  assert.ok(fc.includes("text(uv(source.apiKey)) ?? text(env('FIRECRAWL_API_KEY')) ?? ''"), "apiKey row > env");
  assert.ok(fc.includes("const readSettings = () => resolveSettings(config)"), "配置按调用读取");
  assert.equal((fc.match(/const settings = readSettings\(\)/g) || []).length, 4, "4 个工具每次调用读配置");
  assert.ok(fc.includes("new FirecrawlSearchProvider(readSettings, logger)"));
  assert.ok(fc.includes("new FirecrawlFetchProvider(readSettings, logger)"));
  assert.ok(!fc.includes("this.settings"), "provider 不再保存快照");
  assert.ok(fc.includes("USER_AGENT = 'dsh-firecrawl/1.3.0'"));

  const mn = sourceOf(PLUGINS[1], "index.js");
  assert.ok(mn.includes("import z from '@deepseek-ai/schemastery'"));
  assert.ok(mn.includes("export const Config = z.object({"));
  for (const field of ["apiUrl", "timeout", "requestTimeout", "outputDir"]) {
    assert.match(mn, new RegExp(`${field}: z\\.(?:string|number)\\([^\\n]*\\.volatile\\(\\)`), `${field} 应为 volatile`);
  }
  assert.ok(mn.includes(".default(600000)") && mn.includes(".default(60000)"));
  assert.ok(mn.includes("const readConfig = () =>"), "mineru 每次读配置");
  assert.ok(mn.includes("envOf('MINERU_URL')"), "MINERU_URL 兜底");
  assert.ok(!mn.includes("apiUrlConfig"), "不再在 apply 开头快照 apiUrl");
  assert.ok(mn.includes("const { apiUrl, requestTimeout } = readConfig()"));
  assert.ok(mn.includes("const { timeout } = readConfig()"));
  assert.ok(mn.includes("const { outputDir, apiUrl } = readConfig()"));

  for (const def of PLUGINS) {
    const src = sourceOf(def, "index.js") + sourceOf(def, "client.js");
    assert.ok(!/172\.17\.\d+\.\d+/.test(src), `${def.dir} 不得写死现网内网地址`);
  }
});

test("cordis.patch.yml 保持基线（不写 apiUrl/apiKey/outputDir）", () => {
  const fc = sourceOf(PLUGINS[0], "cordis.patch.yml");
  assert.ok(fc.includes("- id: firecrawl"));
  assert.ok(fc.includes("timeout: 30000") && fc.includes("crawlTimeout: 120000"));
  assert.ok(fc.includes("searchProvider: firecrawl"), "web 行 pin 保留");
  assert.ok(!/^\s*apiUrl:/m.test(fc) && !/^\s*apiKey:/m.test(fc));
  const mn = sourceOf(PLUGINS[1], "cordis.patch.yml");
  assert.ok(mn.includes("- id: mineru"));
  assert.ok(mn.includes("timeout: 600000") && mn.includes("requestTimeout: 60000"));
  assert.ok(!/^\s*apiUrl:/m.test(mn) && !/^\s*outputDir:/m.test(mn));
});

test("client.js 静态格式：lazy-CJS、无 ESM 语法、只 require 基线模块、无 console", () => {
  for (const def of PLUGINS) {
    const src = sourceOf(def, "client.js");
    assert.ok(src.startsWith("window.__ModuleLoader__.load({"), "lazy-CJS 头部");
    assert.ok(src.includes(`id: \`${def.pkg}\``), "模块 id 为包名");
    assert.ok(src.includes("factory: require => {"));
    assert.ok(src.includes("return module.exports;"));
    assert.equal(/^\s*(?:import|export)\b/m.test(src), false, "不得含 ESM 语法");
    const reqs = [...src.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
    assert.ok(reqs.length > 0);
    for (const id of reqs) {
      assert.ok(
        ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives/client"].includes(id),
        `只允许基线模块：${id}`,
      );
    }
    assert.ok(src.includes(`key: \`${def.pkg}#${def.rowId}\``), "slot key 精确");
    assert.ok(src.includes("name: `plugins.row.config`"));
    assert.ok(src.includes(`const NS = \`plugins.${def.rowId}Config\``));
    assert.equal(/\bconsole\s*\./.test(src), false, "不得 console 输出（防敏感值泄露）");
    assert.ok(src.includes("jsx.jsxs(prim.SettingsForm"), "使用 SettingsForm 原语");
    assert.ok(src.includes("prim.SettingsValueField"), "使用 SettingsValueField 原语");
    if (def.hasSecret) {
      assert.ok(src.includes("prim.SettingsSecretField"), "firecrawl 使用 SettingsSecretField");
      assert.ok(src.includes("scope.set(`apiKey`, text)"), "secret 经 scope.set 写入");
    } else {
      assert.equal(src.includes("SettingsSecretField"), false, "mineru 无 secret 字段");
    }
  }
});

test("client.js 运行装配：注册 plugins.row.config + 表单字段/secret/hook/动作接线", async () => {
  for (const def of PLUGINS) {
    const { mod, prim, modelCalls, actionsCalls, setCalls } = loadClient(def);
    assert.deepEqual([...mod.inject], ["slots", "locale", "configForms"]);

    const locale = {
      registered: [],
      bound: [],
      bind(ns) {
        this.bound.push(ns);
        return (key) => `${ns}.${key}`;
      },
      register(ns, dicts) {
        this.registered.push([ns, dicts]);
        return () => {};
      },
    };
    const scopesRequested = [];
    const scope = {
      getSnapshot: () => ({ status: "ready", value: {}, base: {}, user: {}, writable: true, revision: 3 }),
      subscribe: () => () => {},
      mutate: async () => true,
      set: async (field, value) => {
        setCalls.push([field, value]);
        return true;
      },
      unset: async () => true,
    };
    const describeFace = {
      getSnapshot: () => ({
        status: "ready",
        error: null,
        view: {
          writable: true,
          hasDocument: true,
          namespaces: [
            {
              ns: def.ns,
              secrets: def.hasSecret ? [{ path: ["apiKey"], set: true }] : [],
            },
          ],
        },
      }),
      subscribe: () => () => {},
      ensure: async () => {},
      acceptView: () => {},
    };
    const configForms = {
      get(ns) {
        scopesRequested.push(ns);
        return scope;
      },
      describe: () => describeFace,
    };
    const registrations = [];
    const slots = {
      inject(name, cb) {
        assert.equal(name, "plugins.row.config");
        return cb();
      },
      register(config, component) {
        registrations.push({ config, component });
        return () => {};
      },
    };
    const effects = [];
    const ctx = {
      locale,
      configForms,
      slots,
      effect(fn, label) {
        effects.push(label);
        return fn();
      },
    };
    mod.apply(ctx);

    assert.deepEqual(scopesRequested, [def.ns], "configForms.get 用 Host 条目 id");
    assert.deepEqual(locale.bound, [`plugins.${def.rowId}Config`]);
    assert.equal(locale.registered.length, 1);
    const [ns, dicts] = locale.registered[0];
    assert.equal(ns, `plugins.${def.rowId}Config`);
    assert.ok(dicts.zh && dicts.en, "中英文字典");
    for (const key of ["title", "description", "save", "saving", "saveFailed", "overridden", "reset", "invalidNumber"]) {
      assert.ok(typeof dicts.zh[key] === "string" && dicts.zh[key].length > 0, `zh.${key}`);
      assert.ok(typeof dicts.en[key] === "string" && dicts.en[key].length > 0, `en.${key}`);
    }
    assert.equal(registrations.length, 1);
    const { config, component } = registrations[0];
    assert.equal(config.name, "plugins.row.config");
    assert.equal(config.key, `${def.pkg}#${def.rowId}`);
    assert.equal(config.locale, ns);

    // SettingsFormModel 构造：字段 spec 顺序 + secret spec（仅 firecrawl）。
    assert.equal(modelCalls.length, 1);
    assert.equal(modelCalls[0].scope, scope);
    assert.deepEqual(Array.from(modelCalls[0].specs, (s) => s.field), def.fields);
    if (def.hasSecret) {
      assert.equal(modelCalls[0].secrets.length, 1);
      assert.equal(modelCalls[0].secrets[0].field, "apiKey");
      await modelCalls[0].secrets[0].write("key-value");
      assert.deepEqual(setCalls, [["apiKey", "key-value"]], "secret write 经 scope.set 且不重置");
    } else {
      assert.equal(modelCalls[0].secrets.length, 0);
    }

    // inject face：hooks 命名 -> use<Hook> 包装，动作齐全。
    const face = config.inject();
    assert.deepEqual(Object.keys(face.hooks), [def.hookName]);
    const store = face.hooks[def.hookName];
    assert.equal(typeof store.getSnapshot, "function");
    assert.equal(typeof store.subscribe, "function");
    for (const action of ["edit", "resetField", "save", "discard"]) {
      assert.equal(typeof face[action], "function", `action ${action}`);
    }

    // summary 视图。
    const hookProp = {
      [def.hookProp]: (selector) => selector(store.getSnapshot()),
    };
    const t = (key) => `${ns}.${key}`;
    assert.equal(
      component({ t, view: "summary", ...hookProp, ...face }),
      `${ns}.description`,
      "summary 返回描述",
    );

    // page 视图：SettingsForm + 字段原语数量/类型/secret 状态。
    const tree = component({ t, view: "page", ...hookProp, ...face });
    assert.equal(tree.type, prim.SettingsForm);
    assert.equal(tree.props.labels.save, `${ns}.save`);
    const children = tree.props.children;
    const valueFields = children.filter((c) => c.type === prim.SettingsValueField);
    const secretFields = children.filter((c) => c.type === prim.SettingsSecretField);
    assert.equal(valueFields.length, def.fields.length, "值字段数量");
    assert.equal(secretFields.length, def.hasSecret ? 1 : 0, "secret 字段数量");
    assert.equal(valueFields.filter((c) => c.props.numeric === true).length, def.numericCount, "数字字段数");
    assert.equal(secretFields.length === 1 ? secretFields[0].props.configured : undefined, def.hasSecret ? true : undefined);
    if (def.hasSecret) {
      assert.equal(secretFields[0].props.stateLabel, `${ns}.keyConfigured`);
      assert.equal(secretFields[0].props.text, "text:apiKey");
    }
    // 字段编辑/重置回调接线（经 actions）。
    const timeoutField = valueFields.find((c) => c.props.id === `plugin-config-${def.rowId}-timeout`);
    assert.ok(timeoutField);
    timeoutField.props.onEdit("4321");
    timeoutField.props.onReset();
    assert.deepEqual(actionsCalls.slice(-2), [["edit", "timeout", "4321"], ["resetField", "timeout"]]);
    // disposal 接线。
    assert.ok(effects.some((label) => label.includes("form subscription")));
    const disposerEffect = effects.length;
    assert.ok(disposerEffect >= 3);
  }
});

test("tgz 契约：新包含 client.js/index.js 且与源文件一致；旧件保留；SHA256SUMS 全部对拍", () => {
  const sumsText = fs.readFileSync(path.join(pkgDir, "SHA256SUMS"), "utf8").trim().split("\n");
  const sums = new Map(sumsText.map((line) => {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert.ok(m, `SHA256SUMS 行格式：${line}`);
    return [m[2], m[1]];
  }));
  for (const def of PLUGINS) {
    for (const version of [def.oldVersion, def.version]) {
      const filename = `${def.dir}-${version}.tgz`;
      const full = path.join(pkgDir, filename);
      assert.ok(fs.existsSync(full), `${filename} 应在位（旧件保留）`);
      const digest = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
      assert.equal(sums.get(filename), digest, `${filename} 与 SHA256SUMS 一致`);
    }
    const filename = `${def.dir}-${def.version}.tgz`;
    const entries = readTarGz(path.join(pkgDir, filename));
    for (const name of [
      "package/index.js",
      "package/client.js",
      "package/package.json",
      "package/cordis.patch.yml",
      "package/locale/zh.json",
      "package/locale/en.json",
      "package/icon.svg",
      "package/docs/DETAIL.md",
    ]) {
      assert.ok(entries.has(name), `${filename} 含 ${name}`);
    }
    assert.deepEqual(
      JSON.parse(entries.get("package/package.json").toString("utf8")),
      manifestOf(def),
      `${filename} 内 package.json 与源清单一致`,
    );
    assert.equal(entries.get("package/index.js").toString("utf8"), sourceOf(def, "index.js"));
    assert.equal(entries.get("package/client.js").toString("utf8"), sourceOf(def, "client.js"));
  }
});
