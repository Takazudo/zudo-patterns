import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales motif size.
  granularityParam(),
  {
    key: 'strokeWeight',
    label: 'Stroke Weight',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
    advanced: true,
  },
  // [hardcoded-const] Jitter fraction was fixed at 0.8 (how much motifs wander off-grid).
  {
    key: 'jitter',
    label: 'Jitter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which color the first motif picks.
  colorOffsetParam(),
];

/**
 * Memphis-squiggle — scattered 1980s Memphis motifs: wavy squiggle lines,
 * dot clusters, and short zigzags strewn across a jittered grid, each rotated
 * and colored from the foreground pool.
 */
// scheme-mode: semantic — bg + scattered squiggle/dot/zigzag motifs from fg pool
export const memphisSquiggle: PatternGenerator = {
  name: 'memphis-squiggle',
  displayName: 'Memphis Squiggle',
  description: 'Scattered Memphis squiggles, dots, and zigzags',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const jitter = getParam(options, paramDefs, 'jitter');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (44 / Math.sqrt(density)) * granularity;
    const motif = cell * 0.5;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * jitter;
        const jy = (rand() - 0.5) * cell * jitter;
        const rotation = rand() * Math.PI * 2;
        const kind = Math.floor(rand() * 3); // 0 squiggle, 1 dots, 2 zigzag
        const colorIdx = Math.floor(rand() * fgColors.length);
        const sizeWobble = 0.7 + rand() * 0.6;

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        const s = motif * sizeWobble;

        if (cx < -s || cx > width + s || cy < -s || cy > height + s) continue;
        if (s < 0.6) continue;

        const color = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, s * strokeWeight);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rotation);

        if (kind === 0) {
          // wavy squiggle
          ctx.beginPath();
          const segs = 4;
          ctx.moveTo(-s, 0);
          for (let i = 1; i <= segs; i++) {
            const t = i / segs;
            const x = -s + t * 2 * s;
            const y = (i % 2 === 0 ? 1 : -1) * s * 0.4;
            const px = -s + (t - 1 / (2 * segs)) * 2 * s;
            ctx.quadraticCurveTo(px, y, x, 0);
          }
          ctx.stroke();
        } else if (kind === 1) {
          // dot cluster
          const dots = 3;
          for (let i = 0; i < dots; i++) {
            const dx = (i - 1) * s * 0.55;
            ctx.beginPath();
            ctx.arc(dx, 0, s * 0.22, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          // zigzag
          ctx.beginPath();
          ctx.moveTo(-s, -s * 0.4);
          ctx.lineTo(-s * 0.33, s * 0.4);
          ctx.lineTo(s * 0.33, -s * 0.4);
          ctx.lineTo(s, s * 0.4);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  },
};
