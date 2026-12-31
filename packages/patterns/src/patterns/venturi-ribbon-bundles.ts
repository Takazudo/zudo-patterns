import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pinch', label: 'Pinch', min: 0.42, max: 0.83, step: 0.01, defaultValue: 0.69 },
  { type: 'slider', key: 'flareLength', label: 'Flare Length', min: 42, max: 94, step: 1, defaultValue: 70 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const venturiRibbonBundles: PatternGenerator = {
  name: 'venturi-ribbon-bundles',
  displayName: 'Venturi Ribbon Bundles',
  description: 'Silk streamlines squeeze through staggered Venturi throats and bloom into asymmetric fans. Fine deposits collect on the two lips of each constriction.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pinch = getParam(options, paramDefs, 'pinch');
    const flareLength = getParam(options, paramDefs, 'flareLength');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.62, Math.min(width, height) / 315 / granularity);
    const halfW = width / (2 * unit);
    const halfH = height / (2 * unit);
    const place = forkPlaces(rand);
    const layout = forkRand(rand);
    const dark = darken(bg, 0);
    const fallBack = contrastRatio(bg, dark) >= 4.5 ? dark : lighten(bg, 1);
    const ink = fgColors.reduce((best, c) => contrastRatio(bg, c) > contrastRatio(bg, best) ? c : best, bg);
    const edge = contrastRatio(bg, ink) >= 3 ? ink : fallBack;
    const paints = fgColors.map(c => contrastRatio(bg, c) < 1.65 ? lerpColor(c, edge, 0.54) : c);
    const paint = (index: number) => paints[wrapIndex(index, paints.length)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const disc = (color: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };

    const rows = Math.ceil(halfH / 88) + 1;
    const cols = Math.ceil(halfW / 174) + 2;
    const flow = layout() > 0.5 ? 1 : -1;
    const drift = layout() * 100;
    ctx.scale(flow, 1);
    for (let j = -rows; j <= rows; j++) {
      const y = j * 88;
      if (Math.abs(y) > halfH + 45) continue;
      const r = place(j);
      const start = (r() - 0.5) * 160 - drift;
      const lanes = unit > 1 ? 7 + Math.floor(4 * r()) : 6;
      const tint = paint(j);
      for (let i = -cols; i <= cols; i++) {
        const x = start + 174 * i;
        if (x > halfW || x + 174 < -halfW) continue;
        const jet = place(j, i);
        const waist = 57 + jet() * 20;
        const skew = (jet() - 0.5) * 34;
        const radius = (1 - pinch) * 36;
        const length = Math.min(174 - waist, flareLength);
        const outlet = waist + length;
        const fan = jet() < 0.5 ? 1 : -1;
        ctx.save();
        ctx.translate(x, y);

        // Interpolate both edges of a ribbon with the same cubic basis.
        // At adjoining sections the width is 72, with horizontal tangents.
        const trace = (t: number, reverse: boolean) => {
          const wide = 36 * t;
          const narrow = skew + t * radius;
          const turn = 7 * fan * (1 - t * t);
          if (reverse) {
            ctx.lineTo(174, wide);
            ctx.lineTo(outlet, wide);
            ctx.bezierCurveTo(outlet - length * 0.42, wide, waist + length * 0.38, narrow + turn, waist, narrow);
            ctx.bezierCurveTo(waist * 0.61, narrow - turn, waist * 0.45, wide, 0, wide);
          } else {
            ctx.moveTo(0, wide);
            ctx.bezierCurveTo(waist * 0.45, wide, waist * 0.61, narrow - turn, waist, narrow);
            ctx.bezierCurveTo(waist + length * 0.38, narrow + turn, outlet - length * 0.42, wide, outlet, wide);
            ctx.lineTo(174, wide);
          }
        };
        for (let k = 0; k < lanes; k++) {
          ctx.beginPath();
          trace(-1 + 2 * k / lanes, false);
          trace(-1 + 2 * (k + (k % 3 === 1 ? 0.51 : 0.83)) / lanes, true);
          ctx.closePath();
          ctx.fillStyle = k % 3 === 1 ? edge : paint(k + j);
          ctx.fill();
        }
        for (const side of [-1, 1]) {
          const lip = skew + side * (radius + 6);
          const margin = side * 41;
          if (side * (margin - lip) > 6) {
            ctx.beginPath();
            ctx.moveTo(waist - 37, margin);
            ctx.quadraticCurveTo(waist - 2, 2 * lip - margin, waist + 37, margin);
            ctx.quadraticCurveTo(waist, lip + (margin - lip) * 0.45, waist - 37, margin);
            ctx.fillStyle = tint;
            ctx.fill();
            if (unit > 0.9) {
              disc(edge, waist, lip + 0.62 * (margin - lip), 3);
              disc(tint, waist + 10, lip + 0.74 * (margin - lip), 1.6);
            }
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
