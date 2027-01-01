import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bulbWaist', label: 'Bulb Waist', min: 4, max: 13, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'tubeRise', label: 'Tube Rise', min: 9, max: 32, step: 1, defaultValue: 22 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const siphonHourglassChain: PatternGenerator = {
  name: 'siphon-hourglass-chain',
  displayName: 'Siphon Hourglass Chain',
  description: 'Glass hourglasses form a hydraulic chain. A bent siphon cuts across each waist and descends below the liquid line in the lower bulb of its neighbour.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bulbWaist = getParam(options, paramDefs, 'bulbWaist');
    const tubeRise = getParam(options, paramDefs, 'tubeRise');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.63, Math.min(width, height) / 320 / granularity);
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

    const columns = Math.ceil(halfW / 92) + 2;
    const rows = Math.ceil(halfH / 120) + 1;
    const drift = (layout() - 0.5) * 65;
    const slope = layout() < 0.5 ? -1 : 1;
    for (let row = -rows; row <= rows; row++) {
      const baseline = row * 120;
      if (Math.abs(baseline) > halfH + 61) continue;
      const phase = drift + (place(row)() - 0.5) * 80;
      const level = (i: number) => baseline + (place(row, i)() - 0.5) * 16;
      ctx.save();
      ctx.scale(slope * (row % 2 ? 1 : -1), 1);
      for (let i = -columns; i <= columns; i++) {
        const x = i * 92 + phase;
        if (Math.abs(x) > halfW + 37) continue;
        const r = place(i, row, 2);
        const liquid = paint(row + i);
        const high = -33 + r() * 13;
        const low = 10 - high * 0.4;
        const neck = bulbWaist * (0.84 + 0.27 * r());
        ctx.save();
        ctx.translate(x, level(i));
        // A single glass outline clips both pools and the narrow trickle.
        ctx.beginPath();
        ctx.moveTo(-26, -45);
        ctx.lineTo(26, -45);
        ctx.bezierCurveTo(41, -16, neck, -14, neck, 0);
        ctx.bezierCurveTo(neck, 14, 41, 16, 26, 45);
        ctx.lineTo(-26, 45);
        ctx.bezierCurveTo(-41, 16, -neck, 14, -neck, 0);
        ctx.bezierCurveTo(-neck, -14, -41, -16, -26, -45);
        ctx.closePath();
        ctx.fillStyle = lerpColor(bg, liquid, 0.13);
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.fillStyle = liquid;
        ctx.fillRect(-34, high, 68, -high - 7);
        ctx.fillRect(-34, low, 68, 45 - low);
        ctx.fillRect(-1.7, -8, 3.4, 20);
        ctx.restore();
        stroke(edge, 2.8);
        for (const sign of [-1, 1]) {
          box(edge, -34, sign * 46 - 3, 68, 6, 3);
          line(bg, 2.5, -21, sign * 35, -20, sign * 29);
        }
        disc(liquid, 0, 16, 2, 3);
        if (unit > 0.85) {
          disc(bg, -9, low + 8, 2.5);
          disc(bg, -14, low + 14, 1.6);
          for (let tick = 0; tick < 5; tick++) {
            const y = tick * 6 + 17;
            line(edge, 1.5, 33, y, tick % 2 ? 36 : 39, y);
          }
        }
        ctx.restore();
      }

      for (let i = -columns; i < columns; i++) {
        const x = i * 92 + phase;
        if (x + 110 < -halfW || x - 16 > halfW) continue;
        const y = level(i);
        const crest = y - 10 - tubeRise;
        const end = level(i + 1) + 34;
        ctx.beginPath();
        ctx.moveTo(x - 8, y - 18);
        ctx.bezierCurveTo(x - 8, y + 9, x + 27, y + 8, x + 39, y - 5);
        ctx.bezierCurveTo(x + 47, y - 13, x + 39, crest, x + 52, crest);
        ctx.bezierCurveTo(x + 72, crest, x + 39, end, x + 82, end);
        stroke(bg, 10);
        stroke(edge, 7);
        stroke(bg, 3);
        poly(edge, x + 16, y - 3, x + 25, y + 2, x + 16, y + 9);
        disc(edge, x + 82, end, 5);
        disc(bg, x + 82, end, 2.5);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
