import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sliceTilt', label: 'Slice Tilt', min: 10, max: 34, step: 1, defaultValue: 21 },
  { type: 'slider', key: 'rootDepth', label: 'Root Depth', min: 12, max: 29, step: 1, defaultValue: 21 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const mossStairCutaway: PatternGenerator = {
  name: 'moss-stair-cutaway',
  displayName: 'Moss Stair Cutaway',
  description: 'Oblique samples of a moss staircase reveal dangling rootlets and slanting beds of fractured stone beneath each green tread.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sliceTilt = getParam(options, paramDefs, 'sliceTilt');
    const rootDepth = getParam(options, paramDefs, 'rootDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.53, Math.min(width, height) / 309 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(rand);
    const scene = forkRand(rand);
    const best = contrastingColor(bg, fgColors, Infinity);
    const ink = contrastRatio(bg, best) >= 2.5 ? best : contrastingColor(bg, ['#000000', '#ffffff'], Infinity);
    const colors = fgColors.map(c => contrastRatio(c, bg) < 1.55 ? lerpColor(c, ink, 0.56) : c);
    const paint = (i: number) => colors[wrapIndex(i, colors.length)];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const stroke = (color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(weight, 0.76 / unit);
      ctx.stroke();
    };
    const fill = (color: string, rim?: string, weight = 1) => {
      ctx.fillStyle = color;
      ctx.fill();
      if (rim) stroke(rim, weight);
    };
    const oval = (x: number, y: number, rx: number, ry: number, turn: number, color: string, rim?: string) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, turn, 0, 2 * Math.PI);
      fill(color, rim);
    };

    const nx = Math.ceil(hx / 144) + 1;
    const ny = Math.ceil(hy / 120) + 1;
    const offset = scene() * 0.5;
    const slope = scene() < 0.5 ? -1 : 1;
    const facet = (color: string, corners: number[], edge = ink) => {
      ctx.beginPath();
      ctx.moveTo(corners[0], corners[1]);
      for (let p = 2; p < corners.length; p += 2) ctx.lineTo(corners[p], corners[p + 1]);
      ctx.closePath();
      fill(color, edge, 1.25);
    };
    for (let j = -ny; j <= ny; j++) {
      const shift = (offset + j * 0.42) % 1;
      for (let i = -nx; i <= nx; i++) {
        const r = place(i, j);
        const x = (i + shift) * 144;
        const y = j * 120 + (r() - 0.5) * 13;
        if (Math.abs(x) > hx + 78 || Math.abs(y) > hy + 79) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(r() < 0.77 ? slope : -slope, 1);
        const count = r() < 0.55 ? 3 : 4;
        const run = 96 / count;
        const rise = 49 / (count - 1);
        const moss = paint(Math.floor(r() * colors.length));
        const soil = lerpColor(paint(i + j), bg, 0.56);
        const cut = (t: number) => 36 + t * sliceTilt;
        const dx = 20;
        const dy = -12;
        facet(lerpColor(ink, bg, 0.27), [36, -40, 56, -52, 56, cut(0) + dy, 36, cut(0)]);
        for (let k = 0; k < count; k++) {
          const left = -60 + k * run;
          const right = left + run;
          const top = 9 - k * rise;
          const start = cut(1 - k / count);
          const end = cut(1 - (k + 1) / count);
          facet(soil, [left, top, right, top, right, end, left, start], soil);
          if (unit > 0.55) {
            const grit = place(i, j, k);
            const base = top + rootDepth + 3;
            for (let p = 0; p < 7; p++) {
              const y = base + grit() * (end - base - 21);
              if (y > base && y < end - 21) {
                oval(left + 4 + grit() * (run - 8), y, 1 + 3 * grit(), 1.5, -0.24, lerpColor(soil, ink, 0.4));
              }
            }
          }
          // The saw intersects both mineral layers at the same inclination.
          for (let h = 0; h < 2; h++) {
            const bed = h * 9;
            const stone = lerpColor(paint(h - j), ink, h ? 0.68 : 0.24);
            facet(stone, [left, start - bed, right, end - bed, right, end - bed - 9, left, start - bed - 9]);
            const joint = left + (0.25 + 0.5 * r()) * run;
            ctx.beginPath();
            ctx.moveTo(joint, start - bed - 4);
            ctx.lineTo(joint + 4, start - bed - 11);
            stroke(bg, 1.4);
          }
          for (let p = 0; p < 3; p++) {
            const a = left + (p + 0.5) * run / 3;
            const distance = rootDepth * (0.65 + 0.42 * r());
            ctx.beginPath();
            ctx.moveTo(a, top);
            ctx.bezierCurveTo(a + 7, top + 7, a - 6, top + distance * 0.74, a + 1, top + distance);
            ctx.moveTo(a, top + distance * 0.52);
            ctx.lineTo(a + 5, top + distance * 0.79);
            stroke(ink, 2.2);
          }
          facet(moss, [left, top, right, top, right + dx, top + dy, left + dx, top + dy]);
          facet(ink, [left, top, right, top, right, top + 4, left, top + 4]);
          for (let p = 0; p < 5; p++) {
            const a = left + (p + 0.5) * run / 5;
            const hue = lerpColor(moss, bg, r() * 0.47);
            oval(a, top - 1, run / 7, 4 + 4 * r(), 0, hue);
            oval(a + 10, top - 7, 3, 1.4, -0.33, bg);
          }
          if (r() < 0.68) {
            ctx.beginPath();
            ctx.moveTo(left + 14, top - 8);
            ctx.quadraticCurveTo(left + 15, top - 15, left + 10, top - 19);
            stroke(ink, 1.3);
            oval(left + 9, top - 19, 5, 2.6, 0.51, moss, ink);
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
