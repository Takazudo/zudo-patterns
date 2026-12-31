import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tankRise', label: 'Tank Rise', min: 24, max: 43, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'bendRadius', label: 'Bend Radius', min: 2, max: 15, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const thermosiphonAttics: PatternGenerator = {
  name: 'thermosiphon-attics',
  displayName: 'Thermosiphon Attics',
  description: 'A cutaway row of pitched roofs exposes hot and cold risers. Chevrons chase each other round the closed loop between a finned heater and a little header tank.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tankRise = getParam(options, paramDefs, 'tankRise');
    const bendRadius = getParam(options, paramDefs, 'bendRadius');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.57, Math.min(width, height) / 320 / granularity);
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

    const shift = (layout() - 0.5) * 80;
    const pitch = 124 + layout() * 12;
    const rows = Math.ceil((halfH + 54) / 102);
    const cols = Math.ceil(halfW / pitch) + 2;
    for (let j = -rows; j <= rows; j++) {
      const offset = shift + (place(j)() - 0.5) * pitch;
      const y = j * 102;
      line(edge, 4, -halfW, y + 42, halfW, y + 42);
      for (let i = -cols; i <= cols; i++) {
        const x = i * pitch + offset;
        if (Math.abs(x) > halfW + 70 || Math.abs(y) > halfH + 54) continue;
        const r = place(i, j);
        const hot = paint(i + 2 * j);
        const cold = paint(i + 2 * j + 1);
        const peak = -43 - r() * 9;
        const top = 19 - tankRise + (r() - 0.5) * 7;
        const span = 31 + r() * 7;
        const mid = (top + 26) / 2;
        ctx.save();
        ctx.translate(x, y);
        if (r() < 0.5) ctx.scale(-1, 1);
        // Truss, ridge vent and the exposed ends of the joists.
        poly(lerpColor(bg, cold, 0.16), -58, 40, -58, -11, 0, peak, 58, -11, 58, 40);
        line(edge, 4, -58, 40, -58, -11, 0, peak, 58, -11, 58, 40);
        line(hot, 6, -63, -10, 0, peak - 2, 63, -10);
        for (const side of [-1, 1]) {
          line(edge, 3, side * 57, 23, side * 44, 40);
          if (unit > 1) disc(bg, side * 58, -10, 1.4);
        }
        if (r() < 0.5) box(edge, -8, peak - 4, 16, 6, 2);
        else line(edge, 3, -5, peak + 10, 5, peak + 10);

        ctx.beginPath();
        ctx.roundRect(-span, top, 2 * span, 26 - top, bendRadius);
        stroke(edge, 8);
        stroke(bg, 4);
        for (const side of [-1, 1]) {
          const px = side * span;
          line(side < 0 ? hot : cold, 2, px, mid - 4, px, mid + 4);
          poly(edge, px - 8, mid - side * 6, px, mid + side * 5, px + 8, mid - side * 6,
            px + 8, mid, px, mid + side * 11, px - 8, mid);
        }
        box(edge, -17, top - 9, 34, 18, 8);
        box(bg, -14, top - 6, 28, 12, 6);
        box(cold, -12, top - 2 + r() * 3, 24, 5, 2);
        line(edge, 3, -4, top - 10, -4, top - 13, 3, top - 13);
        const fins = r() > 0.5 ? 2 : 3;
        for (let f = -fins; f <= fins; f++) {
          box(bg, f * 6 - 3.5, 15, 7, 22, 3);
          box(hot, f * 6 - 2.5, 16, 5, 20, 2);
        }
        // Heat rising off the lower bank.
        if (unit > 0.8) for (const f of [-7, 0, 7]) {
          ctx.beginPath();
          ctx.moveTo(f, 12);
          ctx.bezierCurveTo(f + 5, 9, f - 4, 7, f, 4);
          stroke(hot, 1.7);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
