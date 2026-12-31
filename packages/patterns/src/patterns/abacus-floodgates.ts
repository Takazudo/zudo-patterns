import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beadGap', label: 'Bead Gap', min: 7, max: 29, step: 1, defaultValue: 17 },
  { type: 'slider', key: 'poolDepth', label: 'Pool Depth', min: 25, max: 53, step: 1, defaultValue: 42 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const abacusFloodgates: PatternGenerator = {
  name: 'abacus-floodgates',
  displayName: 'Abacus Floodgates',
  description: 'Rows of counters slide apart on brass rods. Each narrow gap pours a jet down the step into a broad rippling pool in the next register.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beadGap = getParam(options, paramDefs, 'beadGap');
    const poolDepth = getParam(options, paramDefs, 'poolDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.56, Math.min(width, height) / 365 / granularity);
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

    const phase = (layout() - 0.5) * 86;
    const step = layout() < 0.5 ? -28 : 28;
    const cols = Math.ceil(halfW / 112) + 1;
    for (let col = -cols; col <= cols; col++) {
      const x = col * 112 + phase;
      if (Math.abs(x) > halfW + 58) continue;
      const offset = wrapIndex(col, 3) * step + (place(col)() - 0.5) * 16;
      const banks = paint(col);
      const water = paint(col + 2);
      const shallow = lerpColor(bg, water, 0.34);
      const first = Math.floor((-halfH - offset - 15) / 90);
      const last = Math.ceil((halfH - offset + 18) / 90);
      box(edge, x - 56, -halfH, 7, halfH * 2);
      box(lerpColor(bg, banks, 0.42), x - 54, -halfH, 3, halfH * 2);
      for (let row = first; row <= last; row++) {
        const r = place(col, row);
        const y = row * 90 + offset;
        const gate = x + (r() < 0.5 ? -1 : 1) * (3 + r() * 6);
        const floor = y + 90;
        const depth = poolDepth * (0.79 + r() * 0.2);
        const lip = floor - depth;
        const spread = beadGap * 0.5;
        // The jet spreads into a pool just upstream of the next rod.
        box(shallow, x - 45, lip, 94, depth, 4);
        poly(water, gate - spread, y, gate + spread, y,
          gate + spread * 0.75, lip - 7, gate + spread + 7, lip + 5,
          gate - spread - 7, lip + 5, gate - spread * 0.75, lip - 7);
        line(bg, 2.5, gate - spread * 0.42, y + 5, gate - spread * 0.42, lip - 6);
        for (const side of [-1, 1]) {
          const reach = 19 + r() * 8;
          line(water, 3, gate + side * 4, lip + 4, gate + side * reach, lip + 4);
          line(water, 2, gate + side * 9, lip + 10, gate + side * (reach + 8), lip + 10);
          if (unit > 0.9) {
            disc(water, gate + side * (spread + 7), lip - 7, 2.3, 3.1);
            disc(water, gate + side * (spread + 12), lip - 3, 1.6);
          }
        }
        if (depth > 30) line(bg, 2, x - 26, lip + 16, x + 29, lip + 16);
      }
      for (let row = first; row <= last; row++) {
        const r = place(col, row);
        const y = row * 90 + offset;
        const gate = x + (r() < 0.5 ? -1 : 1) * (3 + r() * 6);
        line(edge, 4, x - 53, y, x + 59, y);
        disc(banks, x - 52, y, 5);
        disc(bg, x - 52, y, 2);
        for (const side of [-1, 1]) {
          const rim = gate + side * beadGap / 2;
          const space = 45 - side * (rim - x);
          const count = Math.max(2, Math.round(space / (10 + 4 * r())));
          const w = space / count;
          for (let b = 0; b < count; b++) {
            const cx = rim + side * (b + 0.5) * w;
            const fill = b === 0 ? paint(row + col + 1) : banks;
            disc(bg, cx, y, w * 0.56, 14);
            disc(fill, cx, y, w * 0.45, 12);
            disc(lerpColor(bg, fill, 0.3), cx, y - 6, w * 0.23, 2.6);
          }
        }
      }
    }
    ctx.restore();
  },
};
