/** @typedef {import('@takazudo/zudo-patterns-sdk').ParamDef} ParamDef */

/** The values worth drawing for one parameter: both ends, or every choice. */
export function paramVariants(/** @type {ParamDef} */ def) {
  switch (def.type) {
    case 'slider':
      return [
        { label: `min=${def.min}`, params: { [def.key]: def.min } },
        { label: `max=${def.max}`, params: { [def.key]: def.max } },
      ];
    case 'select':
      return def.options.map((option) => ({
        label: `${option.label}(${option.value})`,
        params: { [def.key]: option.value },
      }));
    case 'toggle':
      return [
        { label: 'off(0)', params: { [def.key]: 0 } },
        { label: 'on(1)', params: { [def.key]: 1 } },
      ];
  }
}

/** True when every pixel is the background colour. */
export function isBlank(pixels, bgHex) {
  const value = Number.parseInt(bgHex.replace('#', ''), 16);
  const [r, g, b] = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] !== r || pixels[i + 1] !== g || pixels[i + 2] !== b) return false;
  }
  return true;
}

export function pixelsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
