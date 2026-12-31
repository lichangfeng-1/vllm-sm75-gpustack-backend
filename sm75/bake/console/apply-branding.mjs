import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const supportedHarnessVersion = "0.2.2-rc.5";
// Adaptation anchors are verified against a fixed release set instead of one
// pinned release: the 0.2.2 baseline plus the 0.2.3-alpha.4 and 0.3.0-rc.4 candidates.
// Every anchor check below stays fail-closed, so any other release still throws.
export const supportedHarnessVersions = [supportedHarnessVersion, "0.2.3-alpha.4", "0.3.0-rc.4"];

export function harnessVersion(base = "/opt/harness/node_modules") {
  try { return JSON.parse(fs.readFileSync(path.join(base, "@deepseek-ai/dsh/package.json"), "utf8")).version; }
  catch { return null; }
}

export function assertHarnessVersion(base) {
  const version = harnessVersion(base);
  if (!supportedHarnessVersions.includes(version))
    throw Error(`Harness adaptation requires ${supportedHarnessVersions.join(" or ")}; installed ${version ?? "unknown"}`);
}

export function applyBranding(base = "/opt/harness/node_modules", consoleRoot = here, runtimeConsoleRoot = consoleRoot) {
  assertHarnessVersion(base);
  const pkg = (name) => path.join(base, "@deepseek-ai", name);
  for (const name of ["dsh-client-ui-layout", "dsh-llm-pi-ai"]) {
    const version = JSON.parse(fs.readFileSync(path.join(pkg(name), "package.json"), "utf8")).version;
    if (!supportedHarnessVersions.includes(version))
      throw Error(`Harness ${name} adaptation requires ${supportedHarnessVersions.join(" or ")}; installed ${version}`);
  }
  const dist = path.join(pkg("dsh-web-frontend"), "dist");
  const index = path.join(dist, "index.html");
  let html = fs.readFileSync(index, "utf8");
  if (!/<title>(DeepSeek Harness|工作台)<\/title>/.test(html))
    throw Error("Harness HTML title anchor changed");
  html = html.replace(/<title>(DeepSeek Harness|工作台)<\/title>/, "<title>工作台</title>")
    .replace(/(?:\/brand\/|\.\/|\/)?favicon(?:-dark)?\.svg(?:\?v=[^"'\s>]*)?/g, "/brand/favicon.svg");
  fs.writeFileSync(index, html);
  fs.copyFileSync(path.join(consoleRoot, "branding/favicon.svg"), path.join(dist, "favicon.svg"));
  const manifestFile = path.join(dist, "manifest.webmanifest");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  manifest.name = manifest.short_name = "工作台";
  manifest.icons = [
    { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/brand/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ];
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

  // The official compiled layout bakes DSH_CLIENT_TITLE into one constant.
  // 0.2.2 minifies the client bundle to one line with backtick literals.
  // Replace only that product name; keep DocumentTitle's dynamic session title
  // and every other native layout feature. Refuse changed or ambiguous output.
  const layout = path.join(pkg("dsh-client-ui-layout"), "lib/client.js");
  const nativeTitle = 'const productTitle=`DeepSeek Harness`;';
  const localTitle = 'const productTitle=`工作台`;';
  const layoutSource = fs.readFileSync(layout, "utf8");
  if (layoutSource.split(nativeTitle).length + layoutSource.split(localTitle).length !== 3)
    throw Error("Harness layout product title anchor changed or is ambiguous");
  fs.writeFileSync(layout, layoutSource.replace(nativeTitle, localTitle));

  // One additional server-side sampling seam. No official bundle is replaced;
  // only the checked title constant above and the call-site below are patched.
  // pi-ai exposes onPayload, but Harness has no provider setting for the extended
  // OpenAI sampling fields. Verify the exact release and injection point at build time.
  const llm = path.join(pkg("dsh-llm-pi-ai"), "lib/index.js");
  let source = fs.readFileSync(llm, "utf8");
  const injection = "...dshSampling(options.provider, model),";
  const marker = "...options.sessionId === void 0 ? {} : { sessionId: String(options.sessionId) },";
  const samplingImport = `import {dshSampling} from ${JSON.stringify(pathToFileURL(path.join(runtimeConsoleRoot, "sampling.mjs")).href)};\n`;
  if (!source.includes(injection)) {
    if (source.split(marker).length !== 2) throw Error("Harness sampling adapter anchor changed");
    source = source.replace(marker, marker + "\n        " + injection);
    source = samplingImport + source;
  } else {
    // Earlier candidates wrote an OS path. Normalize only our own first-line
    // import so reinstall also repairs Windows drive/UNC paths and relocation.
    const ownImport = /^import \{dshSampling\} from "(?:[^"\\\r\n]|\\[^\r\n])*";\r?\n/;
    if (!ownImport.test(source)) throw Error("Harness sampling adapter import anchor changed");
    source = source.replace(ownImport, () => samplingImport);
  }
  // Image-offload seam: map the engine per-prompt image cap (400 "At most N
  // image(s) ...") to IMAGE_OFFLOAD_REQUIRED with offloadImages so
  // dsh-compaction-image-offload retries after omitting the oldest image.
  const imageRuleLine = 'if (/at most \\d+ image\\(s\\)/i.test(message)) return "IMAGE_OFFLOAD_REQUIRED";';
  if (!source.includes(imageRuleLine)) {
    const statusAnchor = 'if (/\\b413\\b/.test(statusSource) || /failed to buffer the request body:\\s*length limit exceeded|payload too large|request body too large/i.test(message)) return "INVALID_REQUEST";';
    const at = source.indexOf(statusAnchor);
    if (at < 0) throw Error("Harness image-cap adapter anchor changed");
    const lineStart = source.lastIndexOf("\n", at) + 1;
    source = source.slice(0, lineStart) + source.slice(lineStart, at) + imageRuleLine + "\n" + source.slice(lineStart);
  }
  if (!source.includes("offloadImages: 1")) {
    const codeAnchor = "code: classifyPiAiError(text, failedResponse(text, response)?.status, message.rawStopReason),";
    const at = source.indexOf(codeAnchor);
    if (at < 0) throw Error("Harness image-offload failure anchor changed");
    const lineStart = source.lastIndexOf("\n", at) + 1;
    const indent = source.slice(lineStart, at);
    const eol = source.indexOf("\n", at);
    source = source.slice(0, eol) + "\n" + indent
      + '...(classifyPiAiError(text, failedResponse(text, response)?.status, message.rawStopReason) === "IMAGE_OFFLOAD_REQUIRED" ? { offloadImages: 1 } : {}),'
      + source.slice(eol);
  }
  fs.writeFileSync(llm, source);

  // v27-④ 文案口径统一（A38/A39 既有口径，用户 2026-12-28 批）：插件页区题「已安装插件」→「本地插件」；
  // 账号菜单「设置」→「通用设置」。锚＝zh 字面量（i18n 各语言独立，仅动中文块）；
  // fail-closed：native+patched 总数≠1 即抛；已打过则跳过（幂等，随 install-native-plugins 启动重放）。
  const uiCopyPatches = [
    ["dsh-client-ui-plugin-manager", "bundlesTitle:`已安装插件`", "bundlesTitle:`本地插件`"],
    ["dsh-client-ui-settings-account", "settings:`设置`", "settings:`通用设置`"],
  ];
  for (const [name, from, to] of uiCopyPatches) {
    const file = path.join(pkg(name), "lib/client.js");
    if (!fs.existsSync(file)) throw Error(`Harness copy anchor file missing: ${name}`);
    const copySource = fs.readFileSync(file, "utf8");
    const nativeCount = copySource.split(from).length - 1;
    const patchedCount = copySource.split(to).length - 1;
    if (nativeCount + patchedCount !== 1)
      throw Error(`Harness copy anchor changed (${name}): native=${nativeCount} patched=${patchedCount}`);
    if (nativeCount === 1) fs.writeFileSync(file, copySource.replace(from, to));
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  applyBranding(process.argv[2]);
