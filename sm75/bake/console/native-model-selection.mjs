import fs from 'node:fs';
import path from 'node:path';
import {resolveManagedSelection} from './plugins/sm75-workbench/lib/managed-model.js';
const marker='/* sm75-managed-model-selection */';
function replaceOnce(source, anchor, replacement) {
  if(source.split(anchor).length!==2)throw Error('Harness model selection anchor changed: '+anchor.slice(0,70));
  return source.replace(anchor,replacement);
}
// 0.2.2 moved the per-request selection choke point out of dsh-api-session-controller
// (selectionFor is gone) into dsh-agent AgentModel.current(), consumed by
// dsh-agent-loop at every pre-step. The explicit-pick / logged-header / default
// branches collapse into the recorded (pending ?? lastUsed) and live-options
// returns; the projection fold retires a pending selection once a matching
// request header lands, replacing the old consume() staleness check.
export function patchServerModelSelection(source) {
  if(source.includes(marker))return source;
  source=replaceOnce(source,'if (recorded !== null) return { ...recorded };','if (recorded !== null) return resolveManagedSelection({ ...recorded });');
  source=replaceOnce(source,'return provider && model ? toSelection(provider, model, reasoningEffort) : void 0;','return provider && model ? resolveManagedSelection(toSelection(provider, model, reasoningEffort)) : void 0;');
  return marker+'\nimport {resolveManagedSelection} from "sm75-workbench/managed-model";\n'+source;
}
// 0.2.2 minifies the client bundle; directory.ts syncInputs reads the selection
// twice (intended for the retained-effort display, selection for the store).
// Both resolve through the managed remap so a stale sm75-local model follows the
// active engine and its reasoning effort never crosses model boundaries.
export function patchClientModelSelection(source) {
  if(source.includes(marker))return source;
  const resolver=`(${resolveManagedSelection.toString()})`;
  // 0.2.2 reads the catalog default inline at both syncInputs sites; 0.2.3 hoists it
  // into an address-aware `defaultSelection` const. Select the release form whose two
  // sites are each present exactly once, then rewrite them in place. Unknown shapes
  // still fail closed, so a future release cannot silently lose the managed remap.
  const forms=[
    ['projected?.next??catalog.value?.default','projected.next??catalog.value.default'],
    ['projected?.next??defaultSelection','projected.next??defaultSelection'],
  ];
  const form=forms.find(([intended,selection])=>source.split(`const intended=${intended};`).length===2&&source.split(`const selection=${selection};`).length===2);
  if(!form)throw Error('Harness model selection anchor changed: client syncInputs sites');
  const [intended,selection]=form;
  source=replaceOnce(source,`const intended=${intended};`,marker+`
                const sm75Local = catalog.value?.groups.find(group=>group.id === 'sm75-local')?.models[0];
                const sm75Current = sm75Local ? {provider:'sm75-local',model:sm75Local.id} : null;
                const intended = ${resolver}(${intended}, sm75Current);`);
  source=replaceOnce(source,`const selection=${selection};`,`const selection = ${resolver}(${selection}, sm75Current);`);
  return source;
}
export function applyManagedModelSelection(base) {
  for(const [pkg,patch,file] of [
    ['dsh-agent',patchServerModelSelection,'index.js'],
    ['dsh-client-ui-model-selection',patchClientModelSelection,'client.js'],
  ]) {
    const target=path.join(base,'@deepseek-ai',pkg,'lib',file);
    fs.writeFileSync(target,patch(fs.readFileSync(target,'utf8')));
  }
}