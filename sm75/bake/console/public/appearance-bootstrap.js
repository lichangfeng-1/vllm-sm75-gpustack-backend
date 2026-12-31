// Run as a classic script before stylesheets. Only confirmed local preferences
// may override CSS defaults while the native preference store is still loading.
(() => {
  if (globalThis.__SM75_APPEARANCE_SNAPSHOT__) return;
  const MIN_PX = 10, MAX_PX = 28, BASE_PX = 14;
  const read = key => {
    try { return globalThis.localStorage?.getItem(key); }
    catch { return null; }
  };
  const savedSize = Number(read('sm75-font-size'));
  const savedMode = read('sm75-color-mode');
  // Q110/C356：自动缩放一律 1×（1920/2560/3840 同基线，高分辨率多出的像素用于展示更多内容/更宽视野，不随窗口放大）。
  // 4K@200% 系统缩放的 CSS 视口即 1920；放大/缩小仅由手动档 10–28px（0.71×–2.0×）提供。
  const autoScale = _width => 1;
  const resolve = () => {
    const raw = read('sm75-ui-scale');
    if (raw !== 'auto') {
      const scale = Number.parseFloat(raw);
      if (Number.isFinite(scale) && scale >= 0.5 && scale <= 3) return { mode: 'manual', scale };
      const legacy = Number(read('sm75-font-size'));
      if (Number.isInteger(legacy) && legacy >= MIN_PX && legacy <= MAX_PX && legacy !== BASE_PX)
        return { mode: 'manual', scale: legacy / BASE_PX };
    }
    return { mode: 'auto', scale: autoScale() };
  };
  const root = globalThis.document?.documentElement;
  const apply = () => {
    const state = resolve();
    if (root) {
      const value = String(state.scale);
      if (root.style.getPropertyValue('--ui-fs') !== value) root.style.setProperty('--ui-fs', value);
      if (root.dataset.sm75ScaleMode !== state.mode) root.dataset.sm75ScaleMode = state.mode;
    }
    return state.scale;
  };
  const manualSize = Number.isInteger(savedSize) && savedSize >= MIN_PX && savedSize <= MAX_PX && savedSize !== BASE_PX ? savedSize : null;
  const colorMode = savedMode === 'light' || savedMode === 'dark' ? savedMode : null;
  globalThis.__SM75_APPEARANCE_SNAPSHOT__ = Object.freeze({fontSize: manualSize, colorMode});
  globalThis.__SM75_FONT_SCALE__ = Object.freeze({autoScale, apply, resolve, minPx: MIN_PX, maxPx: MAX_PX, basePx: BASE_PX});
  if (!root) return;
  apply();
  if (colorMode !== null) {
    root.dataset.sm75ColorMode = colorMode;
    root.style.setProperty('color-scheme', colorMode);
  }
  globalThis.addEventListener?.('resize', () => { if (resolve().mode === 'auto') apply(); });
  globalThis.addEventListener?.('storage', event => {
    if (event.key === 'sm75-ui-scale' || event.key === 'sm75-font-size') apply();
  });
})();
