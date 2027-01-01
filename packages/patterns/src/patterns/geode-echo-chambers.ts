import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'echoBands', label: 'Echo Bands', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'pointLength', label: 'Point Length', min: 0.15, max: 0.4, step: 0.01, defaultValue: 0.28 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const geodeEchoChambers: PatternGenerator = {
  name: 'geode-echo-chambers',
  displayName: 'Geode Echo Chambers',
  description: 'Geodes speak across a seam in the rock. Echoes ring each hollow while one long crystal extends into the tail of a speech bubble.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const echoBands = getParam(options, paramDefs, 'echoBands');
    const pointLength = getParam(options, paramDefs, 'pointLength');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(30, Math.min(width, height) / 2.95 / granularity);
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

    const bands = Math.round(echoBands);
    // Leave room for a full length tail on the speaking side of each
    // chamber. Even with the outline, 0.66 + 0.47 fits inside one pitch.
    const pitch = 1.18;
    for (let j = Math.floor(-hy - 0.6); j <= hy + 0.6; j++) {
      const phase = place(j)() - 0.5;
      const direction = place(j, 44)() < 0.5 ? 1 : -1;
      for (let i = Math.floor((-hx - phase - 0.7) / pitch); i * pitch <= hx - phase + 0.7; i++) {
        const r = place(i, j);
        const x = i * pitch + phase;
        const y = j + 0.042 * Math.sin(i * 2.3 + j);
        if (Math.abs(x) > hx + 0.89 || Math.abs(y) > hy + 0.57) continue;
        const rind = lerpColor(color(i + 3 * j), edge, 0.34);
        const core = lerpColor(edge, color(i - j), 0.16);
        const spike = lerpColor(color(i + 1), bg, 0.37);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(direction, 0.8 + 0.12 * r());
        const slope = (r() - 0.5) * 0.07;
        // A pointed notch in every contour flares into one long crystal.
        const points = 24;
        const phaseAngle = r() * Math.PI * 2;
        const radii = Array.from({ length: points }, (_, n) =>
          0.425 + 0.027 * Math.sin(n * 0.79 + phaseAngle) + 0.037 * (r() - 0.5));
        const at = (n: number, scale: number): Dot => {
          const angle = n * Math.PI * 2 / points;
          const radius = radii[wrapIndex(n, points)] * scale;
          return [radius * Math.cos(angle), radius * Math.sin(angle)];
        };
        const tip: Dot = [0.4 + pointLength * 0.65, 0.28 + pointLength * 0.32 + slope];
        for (let k = 0; k <= bands; k++) {
          const scale = 1 - k * 0.35 / bands;
          const ring = radii.map((_, n) => n === 2 ? [tip[0] * scale, tip[1] * scale] as Dot : at(n, scale));
          poly(k === bands ? core : k % 2 ? lerpColor(rind, bg, 0.79) : rind, ring, k === 0 ? edge : undefined);
        }
        for (let n = 0; n < points; n += 2) {
          const a = at(n - 1, 0.68);
          const b = at(n + 1, 0.68);
          // The ridge runs from the middle of the base to the apex.
          // Inward points keep a readable depth even with a short tail.
          const point = n === 2 ? tip : at(n, 0.31 + 0.115 * r() - 0.34 * (pointLength - 0.15));
          const mid: Dot = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          poly(spike, [a, point, b]);
          poly(n % 4 ? chalk : ink, [a, mid, point]);
        }
        if (unit > 50) {
          for (let t = 0; t < 3; t++) {
            const u = -0.47 + r() * 0.17;
            const v = 0.3 + r() * 0.12;
            poly(rind, [[u, v], [u + 0.054, v - 0.026], [u + 0.026, v + 0.047]]);
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
