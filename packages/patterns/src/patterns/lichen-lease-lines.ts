import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bayDepth', label: 'Bay Depth', min: 3, max: 10, step: 0.5, defaultValue: 6 },
  { type: 'slider', key: 'stakeStep', label: 'Stake Step', min: 4, max: 9, step: 1, defaultValue: 6 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const lichenLeaseLines: PatternGenerator = {
  name: 'lichen-lease-lines',
  displayName: 'Lichen Lease Lines',
  description: 'Survey ropes hug the inlets of floating lichen colonies. Short perpendicular lines moor each scalloped shore to rows of wooden stakes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bayDepth = getParam(options, paramDefs, 'bayDepth');
    const stakeStep = getParam(options, paramDefs, 'stakeStep');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.51, Math.min(width, height) / 328 / granularity);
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

    const shelf = scene() * Math.PI;
    const bias = scene() * 0.65;
    const nx = Math.ceil(hx / 139) + 1;
    const ny = Math.ceil(hy / 134) + 1;
    // Small sets of tidal marks between the islands keep the open water legible.
    const water = lerpColor(ink, bg, 0.54);
    for (let j = -ny; j <= ny; j++) {
      for (let i = -nx; i <= nx; i++) {
        const x = (i + 0.25) * 139;
        const y = (j + 0.5) * 134;
        if (Math.abs(x) > hx + 36 || Math.abs(y) > hy + 9) continue;
        ctx.beginPath();
        for (let q = -1; q <= 1; q++) {
          const bx = x + q * 7;
          const by = y + q * 6;
          ctx.moveTo(bx - 17, by);
          ctx.bezierCurveTo(bx - 10, by - 7, bx, by + 6, bx + 12, by);
        }
        stroke(water, 1.55);
      }
    }
    for (let j = -ny; j <= ny; j++) {
      for (let i = -nx; i <= nx; i++) {
        const r = place(i, j);
        const x = (i + j % 2 * 0.48 + (r() - 0.5) * 0.13) * 139;
        const y = j * 134 + Math.sin(i + shelf) * 10 + (r() - 0.5) * 11;
        if (Math.abs(x) > hx + 94 || Math.abs(y) > hy + 94) continue;
        const lichen = paint(Math.floor(r() * colors.length));
        const rim = lerpColor(lichen, bg, 0.58);
        const bays = 4 + Math.floor(r() * 4);
        const phase = r() * Math.PI * 2;
        const scale = 0.8 + r() * 0.23;
        ctx.save();
        ctx.translate(x, y);
        const rotation = shelf + r() * Math.PI;
        ctx.rotate(rotation);
        const coast = (k: number) => {
          const a = k * Math.PI / 48;
          const radius = scale * (41 + 6 * Math.cos(3 * a + bias) + bayDepth * Math.sin(a * bays + phase)
            + 2 * Math.sin(11 * a + phase) + 1.5 * Math.sin(19 * a));
          return { x: radius * Math.cos(a), y: 0.86 * radius * Math.sin(a) };
        };
        const points = Array.from({ length: 96 }, (_, k) => coast(k));
        const boundary = (size: number) => {
          ctx.beginPath();
          points.forEach(({ x, y }) => ctx.lineTo(x * size, y * size));
          ctx.closePath();
        };
        boundary(1.29);
        fill(lerpColor(bg, lichen, 0.15), water, 1.1);
        boundary(1);
        fill(lichen, ink, 1.8);
        boundary(0.83);
        stroke(bg, 1.5);
        for (let p = 0; p < 10; p++) {
          const k = p * 7;
          const { x, y } = points[k];
          const d = 0.16 + 0.45 * r();
          const w = 3 + 4 * r();
          oval(x * d, y * d, w, w * 0.78, k, rim, ink);
          if (unit > 0.72) oval(x * d, y * d, w * 0.49, w * 0.35, k, ink);
        }
        // Sample the tangent on either side of the same station. Its normal points offshore.
        const step = Math.round(stakeStep);
        for (let k = 0; k < points.length - step / 2; k += step) {
          const { x, y } = points[k];
          const before = points[wrapIndex(k - 2, points.length)];
          const after = points[wrapIndex(k + 2, points.length)];
          const angle = Math.atan2(after.y - before.y, after.x - before.x) - Math.PI / 2;
          const length = 13 + 6 * Math.sin(phase + k * 0.47);
          const bx = x + length * Math.cos(angle);
          const by = y + length * Math.sin(angle);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(bx, by);
          stroke(ink, 1.9);
          ctx.beginPath();
          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(-rotation);
          ctx.moveTo(0, 0);
          ctx.lineTo(0, -9);
          stroke(ink, 4.8);
          oval(0, -9, 3, 1.9, 0, bg, ink);
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
