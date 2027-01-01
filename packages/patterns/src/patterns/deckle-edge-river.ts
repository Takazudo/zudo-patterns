import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tearDepth', label: 'Tear depth', min: 3, max: 15, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'fiberReach', label: 'Fiber reach', min: 0.25, max: 1.25, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const deckleEdgeRiver: PatternGenerator = {
  name: 'deckle-edge-river',
  displayName: 'Deckle Edge River',
  description: 'A sheet pulled apart into winding channels keeps matching teeth on opposite banks. Strands of pulp bridge the currents above little folded paper boats and eddies.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tearDepth = getParam(options, paramDefs, 'tearDepth');
    const fiberReach = getParam(options, paramDefs, 'fiberReach');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(45, Math.min(width, height) * 0.37 / granularity);
    const halfW = width * 50 / unit, halfH = height * 50 / unit;
    const pigment = contrastingColor(bg, fgColors, 20);
    const ink = contrastRatio(bg, pigment) < 2.5 ? contrastingColor(bg, ['#000000', '#ffffff'], 20) : pigment;
    const paint = (i: number) => {
      const color = fgColors[wrapIndex(i, fgColors.length)];
      return contrastRatio(bg, color) < 1.45 ? lerpColor(color, ink, 0.52) : color;
    };
    const layout = forkRand(rand), place = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit / 100, unit / 100);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const skew = layout() * 0.46 - 0.23;
    const phase = layout() * 100;
    const step = 100;
    const weight = Math.max(1.15, 65 / unit);
    // Sample the same fracture on both banks, including the ends of adjacent reaches.
    for (let j = Math.floor((-halfH - 55) / step); j * step < halfH + 52; j++) {
      const start = j * step * skew + phase;
      for (let i = Math.floor((-halfW - start - 105) / 101); i * 101 + start < halfW + 100; i++) {
        const r = place(i, j);
        const water = lerpColor(paint(i), ink, 0.35);
        const phaseX = place(i)() * 6.28;
        const drift = (y: number) => Math.sin(y / 47 + phaseX) * 16 + y * skew;
        const bank = (k: number, side: number) => {
          const y = k * 2;
          const tooth = place(i, j * 50 + k, 1)() - 0.5;
          return drift(y + j * step) + tooth * tearDepth + side * (21 + 4 * Math.cos((y + j * step) / 26 + phaseX));
        };
        ctx.save();
        ctx.translate(i * 101 + phase, j * step);
        const channel = (extra: number, color: string) => {
          ctx.beginPath();
          for (let k = 0; k <= 50; k++) ctx.lineTo(bank(k, -1) - extra, k * 2);
          for (let k = 50; k >= 0; k--) ctx.lineTo(bank(k, 1) + extra, k * 2);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.lineWidth = 0.65;
          ctx.stroke();
        };
        channel(6, lerpColor(water, bg, 0.28));
        channel(3.7, lerpColor(bg, ink, 0.13));
        channel(0, water);
        ctx.strokeStyle = bg;
        ctx.lineWidth = weight;
        for (let n = 0; n < 12; n++) {
          const k = 4 + Math.floor(r() * 10);
          const from = bank(k, -1) - 2, to = bank(k, 1) + 2;
          const y = k * 2, bend = r() * 14 - 7;
          const reach = Math.min(1, fiberReach * (0.47 + r() * 0.85));
          const a = n % 2 ? from : to, b = n % 2 ? to : from;
          ctx.beginPath();
          ctx.moveTo(a, y);
          ctx.quadraticCurveTo(a + (b - a) * reach / 2, y + bend, a + (b - a) * reach, y + bend * 0.42);
          ctx.stroke();
        }
        ctx.translate(drift(j * step + 62), 62);
        ctx.rotate(r() * 0.7 - 0.35);
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(0, 32);
          ctx.quadraticCurveTo(side * 20, 20, side * 15, -14);
          ctx.stroke();
        }
        if (r() < 0.68) {
          ctx.beginPath();
          ctx.moveTo(-16, -5);
          ctx.lineTo(15, -5);
          ctx.lineTo(9, 4);
          ctx.lineTo(-8, 4);
          ctx.closePath();
          ctx.moveTo(-9, -5);
          ctx.lineTo(2, -17);
          ctx.lineTo(11, -5);
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.fillStyle = lerpColor(bg, water, 0.46);
          ctx.beginPath();
          ctx.moveTo(2, -17);
          ctx.lineTo(11, -5);
          ctx.lineTo(0, -5);
          ctx.fill();
          ctx.strokeStyle = water;
          ctx.beginPath();
          ctx.moveTo(-13, -5);
          ctx.lineTo(13, -5);
          ctx.stroke();
        } else {
          ctx.beginPath();
          for (let k = 0; k <= 56; k++) {
            const a = k / 4;
            ctx.lineTo(k * 0.22 * Math.cos(a), k * 0.33 * Math.sin(a));
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
