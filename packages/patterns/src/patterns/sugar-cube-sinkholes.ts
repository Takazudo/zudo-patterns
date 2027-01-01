import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sinkDepth', label: 'Sink Depth', min: 0.05, max: 0.19, step: 0.01, defaultValue: 0.13 },
  { type: 'slider', key: 'rimSteps', label: 'Rim Steps', min: 2, max: 6, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const sugarCubeSinkholes: PatternGenerator = {
  name: 'sugar-cube-sinkholes',
  displayName: 'Sugar Cube Sinkholes',
  description:
    'Isometric sugar cubes dissolve from the centre out. Concentric steps of crystal facets descend towards a pool while loose grains chip away from the dry edges.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sinkDepth = getParam(options, paramDefs, 'sinkDepth');
    const rimSteps = getParam(options, paramDefs, 'rimSteps');
    const granularity = getParam(options, paramDefs, 'granularity');
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(bg, strongest) >= 3
        ? strongest
        : contrastRatio(bg, darken(bg, 0)) > 4
          ? darken(bg, 0.16)
          : lighten(bg, 0.9);
    const colors = fgColors.map((c) => (contrastRatio(bg, c) > 1.65 ? c : lerpColor(c, ink, 0.68)));
    const pick = (n: number) => colors[wrapIndex(n, colors.length)];
    const place = forkPlaces(forkRand(rand));
    ctx.save();
    ctx.translate(width / 2, height / 2);

    const unit = Math.max(45, (Math.min(width, height) * 0.375) / granularity);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    const rows = Math.ceil(height / (2 * unit * 0.77)) + 2,
      cols = Math.ceil(width / (2 * unit)) + 1;
    const phase = rand() * 6.28;
    const face = (c: string, points: number[][], outline = false) => {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.closePath();
      ctx.fillStyle = c;
      ctx.fill();
      if (outline) {
        ctx.lineWidth = Math.max(0.8 / unit, 0.012);
        ctx.strokeStyle = ink;
        ctx.stroke();
      }
    };
    for (let row = -rows; row <= rows; row++) {
      const drift = 0.43 * Math.sin(phase + row * 2.24);
      for (let col = -cols; col <= cols; col++) {
        const r = place(row, col);
        const x = col + drift + 0.05 * (r() - 0.5),
          y = 0.77 * row - 0.18 + (r() - 0.5) * 0.087;
        if (
          Math.abs(x) > width / (2 * unit) + 0.55 ||
          y > height / (2 * unit) + 0.3 ||
          y < -height / (2 * unit) - 0.72
        )
          continue;
        ctx.save();
        ctx.translate(x, y);
        const crystal = pick(col + row),
          syrup = pick(col - row + 1);
        const heightOfBlock = 0.35 + 0.11 * r();
        const left = lerpColor(bg, crystal, 0.54),
          right = lerpColor(crystal, ink, 0.45);
        face(
          left,
          [
            [-0.456, 0],
            [0, 0.248],
            [0, 0.248 + heightOfBlock],
            [-0.456, heightOfBlock],
          ],
          true,
        );
        face(
          right,
          [
            [0.456, 0],
            [0, 0.248],
            [0, 0.248 + heightOfBlock],
            [0.456, heightOfBlock],
          ],
          true,
        );
        face(
          lerpColor(bg, crystal, 0.14),
          [
            [0, -0.248],
            [0.456, 0],
            [0, 0.248],
            [-0.456, 0],
          ],
          true,
        );
        // Quadrilateral treads meet on the diagonals. Progressively lowering
        // the inner lip makes the rear facets taller than the near facets.
        const offset = (r() - 0.5) * 0.088;
        const rim = (t: number) => {
          const size = 0.38 - 0.318 * t,
            x = offset * t,
            y = sinkDepth * 0.74 * t;
          return [
            [x, y - size * 0.54],
            [x + size, y],
            [x, y + size * 0.54],
            [x - size, y],
          ];
        };
        for (let k = 0; k < rimSteps; k++) {
          const outer = rim(k / rimSteps),
            inner = rim((k + 1) / rimSteps);
          for (let j = 0; j < 4; j++) {
            const next = (j + 1) % 4;
            const depth = (k + 0.5) / rimSteps;
            const tone = lerpColor(bg, j < 2 ? crystal : ink, [0.49, 0.13, 0.28, 0.7][j] + 0.27 * depth);
            face(tone, [outer[j], outer[next], inner[next], inner[j]]);
          }
          ctx.beginPath();
          for (const [x, y] of outer) ctx.lineTo(x, y);
          ctx.closePath();
          ctx.lineWidth = Math.max(0.65 / unit, 0.009);
          ctx.strokeStyle = k % 2 ? bg : ink;
          ctx.stroke();
        }
        face(syrup, rim(1), true);
        for (let k = 0; k < (unit < 70 ? 7 : 26); k++) {
          const u = r() * 0.413 + 0.012,
            v = r() * (heightOfBlock - 0.048) + 0.022;
          const a = k % 2 ? u : -u,
            b = 0.248 - u * 0.54 + v;
          const s = 0.009 + 0.019 * r();
          face(k % 4 < 2 ? bg : crystal, [
            [a - s, b],
            [a, b - 0.82 * s],
            [a + s, b],
            [a, b + 0.82 * s],
          ]);
        }
        for (let k = 0; k < 3; k++) {
          const a = -0.38 + r() * 0.76,
            b = -0.313 + Math.abs(a) * 0.48 - 0.069 * r(),
            s = 0.014 + 0.029 * r();
          face(k === 0 ? ink : crystal, [
            [a - s, b],
            [a, b - s],
            [a + s, b],
            [a, b + s],
          ]);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
