import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'pinnae',
    label: 'Pinnae Count',
    type: 'slider',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'curve',
    label: 'Frond Curve',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.25,
  },
  {
    key: 'pinnaeSpread',
    label: 'Pinnae Spread',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  colorOffsetParam(),
];

/**
 * Fern Fronds — rows of fern frond silhouettes, each with a curving rachis and
 * paired leaflets (pinnae) that shrink toward the tip. Alternating rows face
 * opposite directions so the foliage interlocks.
 */
// scheme-mode: semantic — bg + frond strokes from fg pool
export const fernFronds: PatternGenerator = {
  name: 'fern-fronds',
  displayName: 'Fern Fronds',
  description: 'Rows of curving fern frond silhouettes with paired pinnae',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pinnae = Math.round(getParam(options, paramDefs, 'pinnae'));
    const curve = getParam(options, paramDefs, 'curve');
    const pinnaeSpread = getParam(options, paramDefs, 'pinnaeSpread');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 3) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';

    for (let r = -2; r < rows; r++) {
      const dir = r % 2 === 0 ? 1 : -1;
      for (let c = -2; c < cols; c++) {
        const baseX = c * cell + cell / 2;
        const baseY = r * cell + cell * 0.85;
        // Consume rand() unconditionally for PRNG stability.
        const jitter = (rand() - 0.5) * 0.2;
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (baseX < -cell || baseX > width + cell || baseY < -cell || baseY > height + cell) continue;

        const color = fgColors[(colorIdx + colorOffset) % fgColors.length];
        const len = cell * 0.8;
        const tipX = baseX + dir * len * curve;
        const tipY = baseY - len;
        const cpX = baseX + dir * len * curve * 2;
        const cpY = baseY - len * 0.5;

        // Rachis (curving stem)
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, cell * 0.025);
        ctx.beginPath();
        ctx.moveTo(baseX, baseY);
        ctx.quadraticCurveTo(cpX, cpY, tipX, tipY);
        ctx.stroke();

        // Pinnae along the rachis
        ctx.strokeStyle = withAlpha(color, 0.8);
        ctx.lineWidth = Math.max(0.5, cell * 0.014);
        for (let i = 1; i <= pinnae; i++) {
          const t = i / (pinnae + 1);
          // Quadratic bezier point at parameter t
          const mt = 1 - t;
          const px = mt * mt * baseX + 2 * mt * t * cpX + t * t * tipX;
          const py = mt * mt * baseY + 2 * mt * t * cpY + t * t * tipY;
          const leaf = (cell * pinnaeSpread) * (1 - t * 0.7) + jitter * cell * 0.1;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + dir * leaf, py - leaf * 0.4);
          ctx.moveTo(px, py);
          ctx.lineTo(px - dir * leaf * 0.7, py - leaf * 0.4);
          ctx.stroke();
        }
      }
    }
  },
};
