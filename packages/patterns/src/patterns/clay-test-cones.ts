import { darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leanAngle', label: 'Lean Angle', min: 20, max: 108, step: 1, defaultValue: 72 },
  { type: 'slider', key: 'poolWidth', label: 'Pool Width', min: 0.25, max: 0.68, step: 0.01, defaultValue: 0.49 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const clayTestCones: PatternGenerator = {
  name: 'clay-test-cones',
  displayName: 'Clay Test Cones',
  description: 'Pyrometric cones on individual fired tiles bend at different stages of firing, their melting tips reaching into spreading pools of glaze.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leanAngle = getParam(options, paramDefs, 'leanAngle');
    const poolWidth = getParam(options, paramDefs, 'poolWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(28, Math.min(width, height) / 3.2 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const color = (index: number) => fgColors[wrapIndex(index, fgColors.length)];
    const ink = darken(color(0), 0.27);
    const chalk = lighten(bg, 0.86);
    const hair = 0.75 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function line(stroke: string, weight: number, ...points: Dot[]) {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(hair, weight);
      ctx.stroke();
    }

    function disc(fill: string, x: number, y: number, rx: number, ry = rx, rotation = 0) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
    }

    const phase = place(3)() - 0.5;
    for (let j = Math.floor(-hy); j <= hy + 0.5; j++) {
      const course = place(j)() * 0.43 + phase;
      for (let i = Math.floor(-hx - course); i <= hx - course + 0.5; i++) {
        const x = i + course;
        if (Math.abs(x) > hx + 0.5 || Math.abs(j) > hy + 0.5) continue;
        const r = place(i, j);
        const tile = lerpColor(chalk, color(i + j), 0.27 + 0.26 * r());
        const glaze = lerpColor(color(i - j + 1), ink, 0.42);
        const slip = lerpColor(color(i + 2), chalk, 0.53);
        const heat = r();
        const angle = (leanAngle * (0.5 + heat * 0.66)) * Math.PI / 180;
        ctx.save();
        ctx.translate(x, j);
        const slab = (y: number, fill: string) => {
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.roundRect(-0.48, y, 0.96, 0.893, 0.068);
          ctx.fill();
        };
        slab(-0.414, ink);
        slab(-0.48, tile);
        line(chalk, 0.018, [-0.44, 0.26], [-0.44, -0.413], [0.38, -0.413]);
        if (r() < 0.5) ctx.scale(-1, 1);
        ctx.translate(-0.13, 0.22);
        const pool = 0.024 + poolWidth / 2;
        disc(glaze, 0.13, 0, pool, 0.084 + 0.12 * heat);
        disc(lerpColor(glaze, tile, 0.24), 0.14, 0.017, pool * 0.92, 0.06 + heat * 0.095);
        disc(ink, 0, 0, 0.173, 0.067);
        // The foot stays fixed while the soft upper spine curls down.
        const tx = 0.38 * Math.sin(angle);
        const ty = -0.28 - 0.365 * Math.cos(angle) + heat * 0.065;
        const bend = (fill: string, left: number, right: number) => {
          ctx.beginPath();
          ctx.moveTo(left, 0);
          ctx.bezierCurveTo(left * 0.4, -0.41, tx * 0.52 - 0.09, ty - 0.15 * Math.sin(angle), tx, ty);
          ctx.bezierCurveTo(tx * 0.74 + 0.02, ty + 0.093 * Math.cos(angle), right * 0.58, -0.28, right, 0);
          ctx.quadraticCurveTo((left + right) / 2, 0.092, left, 0);
          ctx.fillStyle = fill;
          ctx.fill();
          ctx.lineWidth = Math.max(hair, 0.017);
          ctx.strokeStyle = ink;
          ctx.stroke();
        };
        bend(slip, -0.15, 0.15);
        bend(glaze, 0.033, 0.15);
        line(chalk, 0.023, [-0.096, -0.055], [-0.067, -0.21], [-0.026, -0.3]);
        disc(slip, tx, ty, 0.022, 0.027);
        if (unit > 46) {
          disc(chalk, pool * 0.68 + 0.13, 0.043, 0.041, 0.012, -0.36);
          disc(glaze, 0.42, 0.098, 0.034, 0.021);
          for (let n = 0; n < 10; n++) disc(ink, r() * 0.22 - 0.33, r() * 0.3 - 0.57, r() * 0.013);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
