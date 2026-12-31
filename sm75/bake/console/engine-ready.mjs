import {argValue} from './public/context-config.js';
const fitted = new Map();
const fitKey = p => JSON.stringify([p.id,p.port,p.args,p.env,p.lmcache]);
const isAuto = p => argValue(p.args,'--max-model-len') === '-1';
export function resolvedWindow(p) {
  return isAuto(p) ? fitted.get(fitKey(p)) : undefined;
}
