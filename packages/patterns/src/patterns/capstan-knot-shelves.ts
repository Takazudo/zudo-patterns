import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windCount', label: 'Wind Count', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'sag', label: 'Sag', min: 5, max: 24, step: 1, defaultValue: 15 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const capstanKnotShelves: PatternGenerator = {
  name: 'capstan-knot-shelves',
  displayName: 'Capstan Knot Shelves',
  description: 'A capstan winds several turns between two flanges. The free ends weave over and under a sagging stay before they cradle shelves of small cargo.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windCount = getParam(options, paramDefs, 'windCount');
    const sag = getParam(options, paramDefs, 'sag');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.69, Math.min(width, height) / 352 / granularity);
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

    const cols = Math.ceil(halfW / 134) + 2;
    const rows = Math.ceil(halfH / 119) + 1;
    const start = (layout() - 0.5) * 118;
    const turns = Math.round(windCount);
    const rope = (color: string, w = 4) => {
      stroke(bg, w + 3);
      stroke(color, w);
    };
    for (let j = -rows; j <= rows; j++) {
      const y = j * 119;
      if (Math.abs(y) > halfH + 61) continue;
      const shift = start + (place(j)() - 0.5) * 112;
      for (let i = -cols; i <= cols; i++) {
        const x = i * 134 + shift;
        if (Math.abs(x) > halfW + 69) continue;
        const r = place(j, i);
        const cord = paint(j + i);
        const wood = paint(i - j + 1);
        const twist = r() < 0.5 ? -1 : 1;
        const load = 36 + r() * 12;
        const drop = sag * (0.75 + r() * 0.25);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(twist, 1);
        // A flanged barrel, seen slightly from above.
        box(edge, -38, -45, 76, 17, 5);
        box(lerpColor(bg, wood, 0.42), -28, -51, 56, 29, 11);
        for (const end of [-1, 1]) {
          disc(wood, 25 * end, -36, 8, 20);
          disc(edge, 25 * end, -36, 4.5, 13);
          disc(bg, 25 * end, -36, 2, 6);
        }
        const coil = (k: number) => (k - (turns - 1) / 2) * 32 / turns;
        for (let k = 0; k < turns; k++) {
          const cx = coil(k);
          ctx.beginPath();
          ctx.moveTo(cx - 2, -51);
          ctx.bezierCurveTo(cx - 7, -42, cx + 7, -30, cx + 2, -22);
          rope(cord, Math.min(7, 23 / turns));
        }
        const sling = (side: number) => {
          const sx = side < 0 ? coil(0) : coil(turns - 1);
          ctx.beginPath();
          ctx.moveTo(sx + 2, -22);
          ctx.bezierCurveTo(side * 29, -14, side * 51, -20, side * 44, 0);
          ctx.lineTo(side * 34, load);
          ctx.quadraticCurveTo(side * 33, load + 10, side * 19, load + 7);
          rope(cord);
        };
        sling(-1);
        // The horizontal stay crosses in front of the left fall and behind the right.
        ctx.beginPath();
        ctx.moveTo(-67, -11);
        ctx.quadraticCurveTo(0, -11 + 2 * drop, 67, -11);
        rope(edge, 4.5);
        sling(1);
        ctx.beginPath();
        ctx.moveTo(-39, 17);
        ctx.bezierCurveTo(-67, -11, -21, -15, -39, 17);
        rope(cord, 3.5);
        box(edge, -42, load - 2, 84, 9, 3);
        box(wood, -40, load - 1, 80, 4, 2);
        if (r() > 0.5) {
          for (const cx of [-16, 0, 16]) {
            disc(wood, cx, load - 11, 8.5);
            disc(bg, cx, load - 11, 4);
            disc(edge, cx, load - 11, 2);
          }
        } else {
          for (const cx of [-13, 12]) {
            const h = 12 + r() * 10;
            box(wood, cx - 11, load - h - 3, 22, h, 2);
            line(bg, 3, cx - 4, load - h - 2, cx - 4, load - 5);
          }
        }
        if (unit > 0.85) for (const side of [-1, 1]) {
          disc(bg, side * 34, load + 3, 1.6);
          line(edge, 2, side * 36, load - 17, side * 42, load - 15);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
