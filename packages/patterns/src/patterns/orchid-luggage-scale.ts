import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loadTilt', label: 'Load Tilt', min: 5, max: 21, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'pouchSize', label: 'Pouch Size', min: 0.78, max: 1.18, step: 0.02, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const orchidLuggageScale: PatternGenerator = {
  name: 'orchid-luggage-scale',
  displayName: 'Orchid Luggage Scale',
  description: 'Orchid stems pivot like steelyards. A travelling case weighs down the folded lip of each bloom against a dangling cluster of buds.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loadTilt = getParam(options, paramDefs, 'loadTilt');
    const pouchSize = getParam(options, paramDefs, 'pouchSize');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.56, Math.min(width, height) / 304 / granularity);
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

    const sway = scene() * 18;
    const stride = 157 + 11 * scene();
    const nx = Math.ceil(hx / stride) + 1;
    const ny = Math.ceil(hy / 121) + 1;
    for (let j = -ny; j <= ny; j++) {
      const shift = place(j)() - 0.5;
      for (let i = -nx; i <= nx; i++) {
        const r = place(i, j);
        const x = (i + shift) * stride;
        const y = j * 121 + Math.sin(i * 1.7 + j) * sway * 0.5;
        if (Math.abs(x) > hx + 83 || Math.abs(y) > hy + 72) continue;
        ctx.save();
        ctx.translate(x, y);
        if (r() < 0.5) ctx.scale(-1, 1);
        const stem = paint(i + j);
        const petal = paint(Math.floor(r() * colors.length));
        const bag = lerpColor(paint(i - j + 1), ink, 0.42);
        const tilt = loadTilt * Math.PI / 180 * (0.74 + r() * 0.43);
        const dx = Math.cos(tilt) * 46;
        const dy = Math.sin(tilt) * 46;
        ctx.beginPath();
        ctx.moveTo(-8, 51);
        ctx.bezierCurveTo(12, 36, -8, 0, 0, -20);
        stroke(ink, 6);
        stroke(stem, 3.2);
        for (const s of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(-5, 49);
          ctx.quadraticCurveTo(s * 14, 21, s * 33, 31);
          ctx.quadraticCurveTo(s * 18, 50, -5, 49);
          fill(stem, ink, 1.6);
        }
        ctx.translate(0, -20);
        ctx.beginPath();
        ctx.moveTo(-dx, -dy);
        ctx.lineTo(dx, dy);
        stroke(ink, 5);
        stroke(lerpColor(bg, stem, 0.5), 1.7);
        oval(0, 0, 7, 7, 0, bg, ink);
        oval(0, 0, 4, 4, 0, ink);
        ctx.beginPath();
        ctx.moveTo(-dx, -dy);
        ctx.lineTo(-dx, 24 - dy);
        stroke(ink, 2.5);
        const buds = 2 + Math.floor(r() * 3);
        for (let b = 0; b < buds; b++) {
          const side = b % 2 ? 1 : -1;
          oval(-dx + side * 6, 14 - dy + b * 7, 7, 10, -side * 0.65, petal, ink);
          oval(-dx + side * 7, 12 - dy + b * 7, 1.5, 4, -side * 0.65, bg);
        }
        ctx.translate(dx, dy);
        // The lip hangs below the column. The case stays upright as the lever turns.
        const petals = r() > 0.5 ? 5 : 6;
        for (let p = 0; p < petals; p++) {
          const a = (p / petals) * 2 * Math.PI;
          ctx.save();
          ctx.rotate(a);
          ctx.beginPath();
          ctx.moveTo(0, 2);
          ctx.bezierCurveTo(-22, -17, -7, -31, 2, -26);
          ctx.bezierCurveTo(15, -23, 12, -9, 0, 2);
          fill(lerpColor(petal, bg, p % 2 ? 0.46 : 0.16), ink, 1.2);
          oval(0, -11, 1.3, 8, -0.17, ink);
          ctx.restore();
        }
        oval(0, 1, 6, 6, 0, ink, bg);
        const w = 22 + r() * 7;
        ctx.beginPath();
        ctx.roundRect(-6, 5, 12, 11, 3);
        stroke(bg, 5);
        stroke(ink, 2.6);
        ctx.beginPath();
        ctx.roundRect(-w / 2, 11, w, 22, 4);
        fill(bag, bg, 2);
        for (const s of [-1, 1]) {
          ctx.fillStyle = bg;
          ctx.fillRect(w * 0.29 * s - 1, 12, 2, 18);
        }
        ctx.translate(0, 30);
        ctx.scale(pouchSize, pouchSize);
        ctx.beginPath();
        ctx.moveTo(-25, -7);
        ctx.bezierCurveTo(-18, 7, -26, 17, -8, 16);
        ctx.quadraticCurveTo(0, 24, 8, 16);
        ctx.bezierCurveTo(26, 17, 18, 7, 25, -7);
        ctx.quadraticCurveTo(0, 3, -25, -7);
        fill(petal, ink, 2);
        ctx.beginPath();
        ctx.moveTo(-21, -4);
        ctx.quadraticCurveTo(0, 6, 21, -4);
        stroke(bg, 2.7);
        for (let b = -1; b <= 1; b++) oval(7 * b, 8, 1.6, 2.8, b * 0.38, bg);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
