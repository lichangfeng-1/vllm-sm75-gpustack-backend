import {applyWorkspaceSearch} from './native-workspace.mjs';
import fs from "node:fs";
import path from "node:path";

// 0.2.2 rewrites ThemeRuntime: the Host boot injection (server-side durable
// preference/font sizes embedded into index.html, read back by
// bootstrapPreference/bootstrapFontSizes) supersedes the old cached first-paint
// restore, and a pendingWrites counter settles own writes before adoption.
// What remains ours: the sm75AppearanceRestored flag the brand bridge consumes
// to gate panel-chrome sync until the durable scope arrives, and a forced first
// publish so that arrival is observable even when values are unchanged.
export function patchNativeAppearanceRestore(source) {
  const marker = "/* sm75-appearance-restore */";
  if (source.includes(marker)) return source;
  const initialize = "this.preference=bootstrapPreference();";
  const adopt = "adopt(){if(this.pendingWrites>0)return;const section=this.host.getSnapshot().value;if(section===void 0)return;";
  const unchanged = "if(this.preference===section.preference&&FONT_ROLES.every(role=>this.fontSizes[role]===fontSizes[role]&&this.fontFamilies[role]===fontFamilies[role]))return;";
  for (const anchor of [initialize, adopt, unchanged])
    if (source.split(anchor).length !== 2) throw Error("Harness appearance restore anchor changed");
  return source.replace(initialize, initialize + marker + "this.sm75AppearanceRestored=false;")
    .replace(adopt, adopt + "const firstAppearance=this.sm75AppearanceRestored!==true;this.sm75AppearanceRestored=true;")
    .replace(unchanged, "if(!firstAppearance&&this.preference===section.preference&&FONT_ROLES.every(role=>this.fontSizes[role]===fontSizes[role]&&this.fontFamilies[role]===fontFamilies[role]))return;");
}

// 0.2.2 queues every settings write through write() with a pendingWrites counter
// and adopts only once it reaches zero — the race the old font/theme settlement
// patches fixed is absorbed. Still expose the write promise (the brand bridge's
// fontSettled awaits it) and handle rejection with a warning instead of leaving
// it unhandled, matching the old settlement contract.
export function patchNativeAppearanceWrites(source) {
  const marker = "/* sm75-appearance-write-settlement */";
  if (source.includes(marker)) return source;
  const write = "write(operation){this.pendingWrites+=1;operation().finally(()=>{this.pendingWrites-=1;this.adopt()})}";
  if (source.split(write).length !== 2) throw Error("Harness appearance write anchor changed");
  return source.replace(write, "write(operation){this.pendingWrites+=1;" + marker
    + "this.sm75AppearanceWrite=Promise.resolve(operation()).then(accepted=>{this.pendingWrites-=1;this.adopt();return accepted},error=>{this.pendingWrites-=1;this.adopt();this.ctx.logger?.warn?.(\"Unable to save appearance settings\",error);return false})}");
}

// Fixed-release adapter: retain each owner's service, store and child-slot
// declarations; replace only visual shell components at render time.
export function applyUnifiedShell(base) {
  applyWorkspaceSearch(base);
  for (const [pkg, name, renderer] of [
    ["dsh-client-ui-layout", "AppFrame", "frame"],
    ["dsh-client-ui-sidebar", "SidebarRoot", "sidebar"],
    ["dsh-client-ui-conversation", "ConversationHeader", "header"],
    ["dsh-client-ui-settings-general", "SettingsRoot", "settings"],
    ["dsh-client-ui-settings-general", "GeneralSection", "generalSettings"],
  ]) {
    const file = path.join(base, "@deepseek-ai", pkg, "lib/client.js");
    let source = fs.readFileSync(file, "utf8");
    const marker = "/* sm75-unified-shell:" + name + " */";
    if (source.includes(marker)) continue;
    const anchor = "function " + name + "(";
    if (source.split(anchor).length !== 2) throw Error("Harness unified shell anchor changed: " + name);
    source = source.replace(anchor, marker + "\nfunction " + name + "(props) {\n"
      + "  const shell = globalThis.__SM75_NATIVE_SHELL__;\n"
      + "  if (!shell) throw Error('SM75 unified shell is not ready');\n"
      + "  return shell." + renderer + "(props, Native" + name + ");\n}\nfunction Native" + name + "(");
    fs.writeFileSync(file, source);
  }
  // Read the owner's live store before issuing panel navigation: reselecting
  // the already-active conversation must not abort initial workspace restore.
  // 0.2.2 inlines the panelInfo snapshot argument at the LayoutController tail,
  // while 0.2.3 hoists it into a named const and passes that const. Both forms
  // end the construction statement in scope of `layout` and `instance`, so the
  // reader is inserted after whichever release form is present (fail-closed).
  const layoutFile=path.join(base,"@deepseek-ai/dsh-client-ui-layout","lib/client.js");
  let layoutSource=fs.readFileSync(layoutFile,"utf8");
  if (!layoutSource.includes("/* sm75-active-panel-reader */")) {
    const anchors=[
      "{getSnapshot:()=>instance.getSnapshot().panelInfo,subscribe:listener=>instance.subscribe(listener)});",
      "const layout=new LayoutController(instance.actions,id=>ctx.slots.entries(`main`).some(entry=>entry.options.key===id),panelInfo);",
    ];
    const anchor=anchors.find(a=>layoutSource.split(a).length===2);
    if (!anchor)
      throw Error("Harness panel reader anchor changed");
    layoutSource=layoutSource.replace(anchor,anchor+"/* sm75-active-panel-reader */layout.sm75ActivePanel=()=>instance.getSnapshot().panelInfo.activePanelId;");
    fs.writeFileSync(layoutFile,layoutSource);
  }
  // AppFrame owns the native durable-session document title. Its visual
  // replacement must still mount that owner instead of leaving it unreachable.
  const titleMarker = "/* sm75-native-document-title */";
  if (!layoutSource.includes(titleMarker)) {
    const delegate = "return shell.frame(props, NativeAppFrame);";
    if (layoutSource.split(delegate).length !== 2 || layoutSource.split("function DocumentTitle(").length !== 2)
      throw Error("Harness native document title anchor changed");
    layoutSource = layoutSource.replace(delegate, titleMarker + "\n  return shell.frame({...props, sm75DocumentTitle: DocumentTitle}, NativeAppFrame);");
    fs.writeFileSync(layoutFile, layoutSource);
  }
  // This native control now scales the entire shared interface (the brand
  // font-scale layer drives --ui-fs from the text role). Keep its original
  // settings store and actions, but describe the actual scope. 0.2.2 ships
  // per-role rows; only the text row is global, so only its copy changes.
  const themeFile=path.join(base,"@deepseek-ai/dsh-client-ui-theme","lib/client.js");
  let theme=fs.readFileSync(themeFile,"utf8");
  for (const [pattern, value] of [
    [/("fontSize\.text\.title"\s*:\s*)`(?:字号大小|全局字号)`/g,"全局字号"],
    [/("fontSize\.text\.description"\s*:\s*)`(?:仅影响会话内容的字号|统一调整侧栏、表单、会话与使用统计的字号)`/g,"统一调整侧栏、表单、会话与使用统计的字号"],
    [/("fontSize\.text\.title"\s*:\s*)`(?:Font size|Global font size)`/g,"Global font size"],
    [/("fontSize\.text\.description"\s*:\s*)`(?:Only affects conversation content|Adjusts sidebar, forms, conversations and usage statistics)`/g,"Adjusts sidebar, forms, conversations and usage statistics"],
  ]) {
    if ([...theme.matchAll(pattern)].length!==1) throw Error("Harness global font copy anchor changed");
    theme=theme.replace(pattern, (_match, prefix)=>prefix+"`"+value+"`");
  }
  fs.writeFileSync(themeFile,patchNativeAppearanceWrites(patchNativeAppearanceRestore(theme)));
  // DSH 的 frontend-static 在文档里注入 <base href="./">（document-relative），
  // open-in-app client 的路由常量因此保持 `open-in-app/...`：面板把工作台挂在
  // /harness-ui/ 下后，浏览器解析成 /harness-ui/open-in-app/...，bridge 的
  // harnessPath() 剥掉 /harness-ui 正好命中 DSH 的 /open-in-app/...。旧补丁曾把
  // 常量改成 `/harness-ui/open-in-app/...`，在 /harness-ui/ 文档里解析成
  // /harness-ui/harness-ui/open-in-app/... → 404；这里只幂等修复旧镜像里的
  // 已打补丁副本，新源码不再改写。
  repairOpenInAppClient(base);
}

// 旧 native-shell 把 open-in-app 路由改写成 `/harness-ui/open-in-app/...` 留下的
// 双前缀缺陷：还原为 document-relative 的 `/open-in-app/...`（幂等，纯函数）。
export function repairOpenInAppRoutes(source) {
  return source.replaceAll("`/harness-ui/open-in-app/", "`/open-in-app/");
}

// 修复 base/node_modules 下已打进镜像的 open-in-app client.js。文件不存在或无需
// 修复返回 false；只读文件系统写失败返回 false（不阻断面板启动）。
export function repairOpenInAppClient(base) {
  const file = path.join(base, "@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js");
  let source;
  try { source = fs.readFileSync(file, "utf8"); } catch { return false; }
  const repaired = repairOpenInAppRoutes(source);
  if (repaired === source) return false;
  try { fs.writeFileSync(file, repaired); } catch (error) {
    console.warn("Harness open-in-app route repair failed: " + (error?.message || error));
    return false;
  }
  return true;
}