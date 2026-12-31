import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stackDepth', label: 'Stack Depth', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'forkLift', label: 'Fork Lift', min: 5, max: 27, step: 1, defaultValue: 16 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const forkliftNestingCorners: PatternGenerator = {
  name: 'forklift-nesting-corners',
  displayName: 'Forklift Nesting Corners',
  description: 'Twin steel forks lift a stack of empty corner trays in an isometric warehouse. Missing front corners reveal the smaller shells inside each crate.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stackDepth = getParam(options, paramDefs, 'stackDepth');
    const forkLift = getParam(options, paramDefs, 'forkLift');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.64, Math.min(width, height) / 322 / granularity);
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
    const line = (color: string, weight: number, ...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      stroke(color, weight);
    };
    const poly = (color: string, ...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    const box = (color: string, x: number, y: number, w: number, h: number, r = 0) => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const disc = (color: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const stroke = (color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9 / unit, weight);
      ctx.stroke();
    };

    const offset = (layout() - 0.5) * 80;
    const cols = Math.ceil(halfW / 131) + 2;
    const rows = Math.ceil(halfH / 106) + 1;
    for (let j = -rows; j <= rows; j++) {
      const skew = offset + wrapIndex(j, 2) * 65;
      for (let i = -cols; i <= cols; i++) {
        const x = i * 131 + skew;
        const y = j * 106;
        if (Math.abs(x) > halfW + 70 || Math.abs(y) > halfH + 66) continue;
        const r = place(i, j);
        const steel = paint(i + j + 2);
        const base = 24 - forkLift * (0.55 + r() * 0.54);
        const slope = 0.4 + r() * 0.12;
        const notch = 0.24 + r() * 0.33;
        ctx.save();
        ctx.translate(x, y);
        if (r() < 0.5) ctx.scale(-1, 1);
        poly(lerpColor(bg, edge, 0.18), -57, 26, 4, 6, 60, 27, 2, 50);
        // Uprights and the guide with its moving carriage.
        for (const mast of [-55, -40]) {
          box(edge, mast, -38, 7, 74, 2);
          box(bg, mast + 2, -34, 2, 56);
          disc(edge, mast + 3, 36, 7);
          disc(bg, mast + 3, 36, 3);
        }
        box(steel, -58, base - 26, 28, 25, 3);
        for (const tine of [-11, 11]) {
          const start = -32 + tine;
          const h = base - (42 + tine) * slope;
          poly(edge, start - 7, h - 9, start, h - 9, start, h, start + 67, h + 67 * slope,
            start + 60, h + 67 * slope + 3, start - 7, h + 4);
          line(steel, 3, start, h, start + 63, h + 63 * slope);
        }

        ctx.translate(10, base - 1);
        const depth = Math.round(stackDepth);
        const shell = (k: number, front: boolean) => {
          const w = 39 - k * 7;
          const h = w * slope;
          const bottom = -k * 2;
          const rim = -18 - k * 3;
          const color = paint(i - j + k);
          for (const side of [-1, 1]) {
            const gap = front ? notch : 0;
            const rise = front ? 1 : -1;
            const end = side * w * gap;
            const v = (1 - gap) * h * rise;
            const face = lerpColor(color, bg, (side < 0 ? 0.12 : 0.45) + (front ? 0 : 0.21));
            poly(face, side * w, rim, end, rim + v, end, bottom + v, side * w, bottom);
            stroke(bg, 1.5);
            line(color, 3, side * w, rim, end, rim + v);
            if (front && unit > 0.85 && k === 0) {
              line(bg, 3, side * (w - 5), rim + 8, side * (w - 12), rim + 8 + 7 * slope);
              disc(edge, side * (w - 4), bottom - 2, 1.5);
            }
          }
        };
        for (let k = 0; k < depth; k++) shell(k, false);
        for (let k = depth - 1; k >= 0; k--) shell(k, true);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
