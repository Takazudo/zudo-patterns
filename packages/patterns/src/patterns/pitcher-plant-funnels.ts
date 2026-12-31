import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'throatWidth', label: 'Throat Width', min: 17, max: 32, step: 1, defaultValue: 25 },
  { type: 'slider', key: 'dropReach', label: 'Drop Reach', min: 9, max: 27, step: 1, defaultValue: 18 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const pitcherPlantFunnels: PatternGenerator = {
  name: 'pitcher-plant-funnels',
  displayName: 'Pitcher Plant Funnels',
  description: 'A cascade of folded pitcher plants joins inverted diamond throats, with heavy drops sliding down the fluted traps.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const throatWidth = getParam(options, paramDefs, 'throatWidth');
    const dropReach = getParam(options, paramDefs, 'dropReach');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.5, Math.min(width, height) / 316 / granularity);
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

    const phase = scene() * Math.PI * 2;
    const winding = scene() * 0.85;
    const rows = Math.ceil(hy / 112) + 1;
    const cols = Math.ceil(hx / 104) + 1;
    const diamond = (x: number, y: number, w: number, h: number, hue: string, edge: string) => {
      ctx.beginPath();
      ctx.moveTo(x - w, y);
      ctx.lineTo(x, y - h);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      fill(hue, edge, 1.7);
    };
    for (let i = -cols; i <= cols; i++) {
      const vine = place(i)();
      const x = i * 104 + Math.cos(phase + i) * 8;
      if (Math.abs(x) > hx + 62) continue;
      const offset = (vine - 0.5) * 99;
      for (let j = -rows; j <= rows; j++) {
        const y = j * 112 + offset;
        if (Math.abs(y) > hy + 88) continue;
        const r = place(i, j);
        const side = (i + j) % 2 === 0 ? 1 : -1;
        const w = throatWidth * (0.96 + 0.16 * r());
        const hue = paint(Math.floor(r() * colors.length));
        const rim = lerpColor(paint(i + j), bg, 0.35);
        const neck = 8 + winding * 8;
        ctx.save();
        ctx.translate(x, y);
        // The neck and the next lid share the vertical axis of the vine.
        ctx.beginPath();
        ctx.moveTo(0, -56);
        ctx.bezierCurveTo(53 * side, -37, -55 * side, 38, 0, 56);
        stroke(ink, 4);
        stroke(hue, 2);
        ctx.scale(side, side);
        ctx.beginPath();
        ctx.moveTo(-w, -28);
        ctx.bezierCurveTo(-w, -2, -12, -10, -neck, 17);
        ctx.quadraticCurveTo(-neck - 5, 45, 0, 48);
        ctx.quadraticCurveTo(neck + 8, 41, neck, 16);
        ctx.bezierCurveTo(12, 0, w, -8, w, -28);
        ctx.lineTo(0, -16);
        ctx.closePath();
        fill(hue, ink, 2.5);
        ctx.beginPath();
        ctx.moveTo(-w + 3, -25);
        ctx.lineTo(-6, 17);
        ctx.lineTo(0, 46);
        ctx.lineTo(0, -19);
        fill(lerpColor(hue, bg, 0.54));
        for (let k = 0; k < 4; k++) {
          const a = 8 + k * 6;
          oval(neck * 0.48, a, 2.3, 1.5, -0.58, bg);
        }
        ctx.beginPath();
        ctx.moveTo(-5, -36);
        ctx.quadraticCurveTo(-25, -68, -42, -43);
        ctx.quadraticCurveTo(-20, -36, -5, -36);
        fill(hue, ink, 2);
        diamond(0, -28, w + 3, 14, rim, ink);
        diamond(0, -28, w - 4, 8.5, ink, bg);
        // Gravity is independent of the alternating orientation of the traps.
        ctx.scale(side, side);
        const bead = 5 + r() * 2;
        const end = -28 * side + dropReach;
        ctx.beginPath();
        ctx.moveTo(0, -28 * side);
        ctx.lineTo(0, end);
        stroke(bg, 3.2);
        ctx.beginPath();
        ctx.moveTo(0, end - 10);
        ctx.bezierCurveTo(-2 * bead, end + 9, -1, end + 11, 0, end + 10);
        ctx.bezierCurveTo(bead, end + 11, 1.7 * bead, end + 3, 0, end - 10);
        fill(bg, ink, 1.7);
        oval(2, end + 4, 1.2, 2.3, 0.48, ink);
        if (r() > 0.53) oval(0, end + 15, 2, 2.7, 0, rim, ink);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
