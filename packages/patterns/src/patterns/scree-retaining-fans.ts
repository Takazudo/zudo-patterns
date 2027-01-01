import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fanAngle', label: 'Fan Angle', min: 36, max: 86, step: 1, defaultValue: 65 },
  { type: 'slider', key: 'ledgeCount', label: 'Ledge Count', min: 2, max: 5, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const screeRetainingFans: PatternGenerator = {
  name: 'scree-retaining-fans',
  displayName: 'Scree Retaining Fans',
  description: 'At the foot of each broken crag, a branching fall of triangular scree pushes successive courses of a retaining wall downhill.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fanAngle = getParam(options, paramDefs, 'fanAngle');
    const ledgeCount = getParam(options, paramDefs, 'ledgeCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(32, Math.min(width, height) / 2.6 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const color = (index: number) => fgColors[wrapIndex(index, fgColors.length)];
    const ink = darken(color(0), 0.27);
    const chalk = lighten(bg, 0.86);
    const edge = contrastRatio(ink, bg) > contrastRatio(chalk, bg) ? ink : chalk;
    const hair = 0.75 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function poly(fill: string, points: Dot[], rim?: string, weight = 0.013) {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (rim) {
        ctx.lineWidth = Math.max(hair, weight);
        ctx.strokeStyle = rim;
        ctx.stroke();
      }
    }

    const courses = Math.round(ledgeCount);
    const spread = Math.tan(fanAngle * Math.PI / 360);
    for (let row = Math.floor(-hy); row <= hy + 1; row++) {
      const phase = place(row)() - 0.5;
      for (let col = Math.floor(-hx - phase); col <= hx - phase + 0.55; col++) {
        const r = place(col, row);
        const x = col + phase;
        if (Math.abs(x) > hx + 0.55 || Math.abs(row) > hy + 0.65) continue;
        const peak = (r() - 0.5) * 0.32;
        const high = -0.34 - r() * 0.15;
        const stone = color(col + row);
        const ridge = lerpColor(ink, stone, 0.32);
        ctx.save();
        ctx.translate(x, row);
        poly(ridge, [[-0.5, -0.03], [peak - 0.28, high + 0.16], [peak - 0.19, high + 0.15], [peak - 0.12, high], [peak, high + 0.06],
          [peak + 0.056, high - 0.037], [0.29, -0.17], [0.34, -0.19], [0.5, -0.03], [0.2, 0.19], [-0.26, 0.16]]);
        poly(lerpColor(chalk, stone, 0.44), [[-0.5, -0.03], [peak - 0.12, high], [peak - 0.21, -0.07]]);
        // Debris forks as it falls. Each lower level starts from the
        // previous pair of endpoints and divides the deposit into wedges.
        const foot = 0.19 + r() * 0.065;
        const half = 0.12 + 0.39 * spread;
        const toe = (v: number) => foot - 0.12 * v * v;
        function deposit(a: number, b: number, depth: number, source: Dot) {
          const fork = a + (b - a) * (0.36 + 0.28 * r());
          const bottom: Dot = [fork * half, toe(fork)];
          const tint = color(row + Math.floor(r() * 5));
          poly(lerpColor(tint, depth % 2 ? ink : chalk, 0.44),
            [source, [a * half, toe(a)], bottom, [b * half, toe(b)]], bg, 0.008);
          if (depth === 0) return;
          const branch: Dot = [source[0] * 0.64 + bottom[0] * 0.36, source[1] * 0.64 + bottom[1] * 0.36];
          deposit(a, fork, depth - 1, branch);
          deposit(fork, b, depth - 1, branch);
        }
        deposit(-1, 1, unit > 42 ? 3 : 2, [peak, high + 0.05]);
        // The masonry bows down under the fan, with a shared joint at
        // every adjoining pair of triangular blocks.
        const point = (i: number, level: number): Dot => {
          const u = i / 6 - 0.5;
          const load = Math.max(0, 1 - (u / half) ** 2);
          return [u, 0.074 + level * 0.235 / courses + load * (foot - 0.05) * (1 - 0.52 * level / courses)];
        };
        for (let j = 0; j < courses; j++) {
          for (let i = 0; i < 6; i++) {
            const a = point(i, j);
            const b = point(i + 1, j);
            const c = point(i, j + 1);
            const d = point(i + 1, j + 1);
            poly(lerpColor(stone, chalk, r() * 0.36 + 0.4), [a, b, c], ridge, 0.009);
            poly(lerpColor(stone, ink, r() * 0.5 + 0.3), [b, c, d], ridge, 0.009);
          }
        }
        if (unit > 64) {
          for (let n = 0; n < 15; n++) {
            const t = 0.37 + r() * 0.6;
            const dx = peak * (1 - t) + (r() - 0.5) * half * 1.79 * t;
            const dy = high + (foot - high) * t;
            poly(n % 2 ? chalk : ink, [[dx, dy], [dx + 0.049, dy + 0.009], [dx + 0.011, dy - 0.038]]);
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
