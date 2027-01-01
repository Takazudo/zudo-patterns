import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hookReach', label: 'Hook Reach', min: 8, max: 20, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'spurCount', label: 'Spur Count', min: 10, max: 22, step: 1, defaultValue: 16 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const burdockHookExchange: PatternGenerator = {
  name: 'burdock-hook-exchange',
  displayName: 'Burdock Hook Exchange',
  description: 'Ribbed burdock burrs tug in pairs at the edges of a loose packing, their tallest hooked bracts interlocking only at a point of contact.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hookReach = getParam(options, paramDefs, 'hookReach');
    const spurCount = getParam(options, paramDefs, 'spurCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.48, Math.min(width, height) / 329 / granularity);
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

    const bearing = (scene() - 0.5) * 0.57;
    const lean = scene() * 0.28;
    const nx = Math.ceil(hx / 194) + 1;
    const ny = Math.ceil(hy / 119) + 1;
    for (let j = -ny; j <= ny; j++) {
      const drift = place(j)() - 0.5;
      for (let i = -nx; i <= nx; i++) {
        // Each cell owns an unequal pair and its single contact, at local x = 0.
        const r = place(i, j);
        const x = (i + drift * 0.5 + j % 2 * 0.36) * 194;
        const y = j * 119 + (r() - 0.5) * 13 + Math.sin(i + lean * 11) * 7;
        if (Math.abs(x) > hx + 98 || Math.abs(y) > hy + 98) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(bearing + (r() - 0.5) * lean + 0.16 * Math.sin(i - j));
        if (unit > 0.55) {
          const fleck = place(i, j, 1);
          const a = fleck() * 36 - 18;
          const b = fleck() > 0.5 ? 40 : -40;
          oval(a, b, 7, 3, -0.7, paint(i + j), ink);
          oval(a + 11, b - 4, 2.5, 1.5, -0.4, ink);
        }
        const larger = r() < 0.5 ? 1 : -1;
        for (const side of [-1, 1]) {
          const bud = forkRand(r);
          const radius = (side === larger ? 29 : 20) + bud() * 4;
          const hull = paint(Math.floor(bud() * colors.length));
          const vein = lerpColor(hull, ink, 0.56);
          ctx.save();
          if (side > 0) ctx.rotate(Math.PI);
          ctx.translate(-radius - hookReach, 0);
          const tilt = (bud() - 0.5) * 0.55;
          oval(-radius - 5, 1, 10, 4, tilt, vein);
          if (side === larger) {
            oval(-radius - 6, 13, 11, 4.5, -0.83, hull, ink);
            oval(-radius - 6, 13, 8, 0.9, -0.83, bg);
          }
          ctx.beginPath();
          for (let k = 1; k < spurCount; k++) {
            const a = k * 2 * Math.PI / spurCount;
            if (Math.cos(a) > 0.93) continue;
            const tip = radius + 5 + 5 * bud();
            ctx.moveTo(radius * 0.8 * Math.cos(a - 0.18), radius * 0.8 * Math.sin(a - 0.18));
            ctx.lineTo(tip * Math.cos(a + tilt * 0.4), tip * Math.sin(a + tilt * 0.4));
            ctx.lineTo(radius * 0.8 * Math.cos(a + 0.18), radius * 0.8 * Math.sin(a + 0.18));
          }
          fill(vein, ink, 1.25);
          oval(0, 0, radius, radius * 0.96, 0, hull, ink);
          ctx.beginPath();
          for (let k = 0; k < spurCount; k++) {
            const a = k * 2 * Math.PI / spurCount;
            const c = Math.cos(a);
            const s = Math.sin(a);
            ctx.moveTo(radius * c, radius * s * 0.95);
            ctx.quadraticCurveTo(radius * (c * 0.75 - s * tilt), radius * (s * 0.75 + c * tilt),
              radius * c * 0.43, radius * s * 0.43);
          }
          stroke(bg, 1.5);
          oval(-2, -2, radius * 0.52, radius * 0.52, 0, lerpColor(hull, bg, 0.73), ink);
          for (let k = 0; k < 7; k++) {
            const a = k * 2.4;
            const d = radius * Math.sqrt(k) * 0.143;
            oval(-2 + d * Math.cos(a), -2 + d * Math.sin(a), 2.2, 3.2, a, vein);
          }
          ctx.translate(radius + hookReach, 0);
          ctx.beginPath();
          ctx.moveTo(-hookReach - 5, -10);
          ctx.bezierCurveTo(-hookReach, -7, 9, -16, 8, -1);
          ctx.quadraticCurveTo(8, 9, -2, 4);
          stroke(bg, 9);
          stroke(ink, 6);
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
