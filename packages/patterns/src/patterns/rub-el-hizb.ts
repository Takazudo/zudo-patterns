import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.02,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.05,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size.
  granularityParam(),
];

// scheme-mode: minimal-2
export const rubElHizb: PatternGenerator = {
  name: 'rub-el-hizb',
  displayName: 'Rub el Hizb Lattice',
  description: 'Overlapping pairs of offset squares forming eight-point khatim seals tiled into a lattice, the rub-el-hizb star repeated as an interlocking ornamental net.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');

    const cell = Math.max(6, (Math.min(width, height) * 0.22) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const fg = fgColors[0];
    ctx.strokeStyle = fg;
    ctx.lineWidth = Math.max(1, cell * lineWeight);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    void bg;

    const r = cell * 0.44;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        // Draw two overlapping squares rotated 45° to each other (rub el hizb / khatim)
        for (let sq = 0; sq < 2; sq++) {
          const rotation = sq * Math.PI / 4;
          ctx.beginPath();
          for (let i = 0; i < 4; i++) {
            const angle = rotation + (i / 4) * Math.PI * 2 - Math.PI / 4;
            const px = cx + Math.cos(angle) * r;
            const py = cy + Math.sin(angle) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.stroke();
        }

        // Draw center dot of the seal
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.06, 0, Math.PI * 2);
        ctx.fillStyle = fg;
        ctx.fill();
      }
    }
  },
};
