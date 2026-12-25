import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'gridSize',
    label: 'Grid Size',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'ringCount',
    label: 'Ring Count',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'petalBase',
    label: 'Base Petals',
    type: 'slider',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * Mandala rings — concentric rings of repeated petals. Each medallion grows
 * outward in nested rings; the petal count per ring increases with radius and
 * petals alternate fg colors, building the layered mandala bloom.
 */
// scheme-mode: semantic — bg + concentric petal-ring colors from fg pool
export const mandalaRings: PatternGenerator = {
  name: 'mandala-rings',
  displayName: 'Mandala Rings',
  description: 'Concentric mandala rings of repeated petals in a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridSize = Math.max(1, Math.round(getParam(options, paramDefs, 'gridSize')));
    const ringCount = Math.max(1, Math.round(getParam(options, paramDefs, 'ringCount')));
    const petalBase = Math.max(3, Math.round(getParam(options, paramDefs, 'petalBase')));

    const cell = Math.max(width, height) / gridSize / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const petal = (cx: number, cy: number, dist: number, r: number, ang: number): void => {
      const px = cx + Math.cos(ang) * dist;
      const py = cy + Math.sin(ang) * dist;
      ctx.beginPath();
      // Leaf-shaped petal pointing outward.
      ctx.ellipse(px, py, r, r * 0.55, ang, 0, Math.PI * 2);
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const base = Math.floor(rand() * fgColors.length);
        const maxR = cell * 0.47;

        // Draw rings outermost-first (painter's order back-to-front).
        for (let k = ringCount - 1; k >= 0; k--) {
          const t = (k + 1) / ringCount;
          const dist = maxR * t;
          const petalR = (maxR / ringCount) * 0.75;
          const count = petalBase + k * 4;
          const rot = (k % 2) * (Math.PI / count);
          ctx.fillStyle = fgColors[(base + k) % fgColors.length];
          for (let p = 0; p < count; p++) {
            const a = (Math.PI * 2 * p) / count + rot;
            petal(cx, cy, dist, petalR, a);
          }
        }
        // Center disc.
        ctx.fillStyle = fgColors[(base + ringCount) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.14, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
