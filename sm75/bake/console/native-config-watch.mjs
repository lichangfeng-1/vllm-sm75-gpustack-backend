import fs from 'node:fs';
import path from 'node:path';
import {supportedHarnessVersions} from './apply-branding.mjs';

// Harness 0.2.2 ships an equivalent ignored filter in watchConfig: allowing the
// target file and its ancestors (relative(observed, target) is not ".."-prefixed)
// while ignoring unrelated siblings, so a protected sibling can no longer disable
// HMR and config edits. The 0.2.0 sm75-exact-config-watch patch is absorbed;
// re-inserting it would be dead code because upstream's later ignored key wins.
// Keep a fail-closed build-time assertion that the upstream filter is present.
export function applyNativeConfigWatch(base) {
  const root=path.join(base,'@deepseek-ai/dsh-hmr');
  const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
  if(!supportedHarnessVersions.includes(version))throw Error('Harness config watcher requires '+supportedHarnessVersions.join(' or '));
  const file=path.join(root,'lib/index.js');
  const source=fs.readFileSync(file,'utf8');
  const anchor='const remainder = relative(resolve(path), target.filename);';
  const guard='return remainder === ".." || remainder.startsWith(`..${sep}`);';
  if(source.split(anchor).length!==2)throw Error('Harness config watcher upstream ignored filter anchor changed');
  if(source.split(guard).length!==2)throw Error('Harness config watcher upstream ignored guard anchor changed');
}