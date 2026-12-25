import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'ringCount',
    label: 'Ring Count',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'discSpacing',
    label: 'Disc Spacing',
    type: 'slider',
    min: 0.5,
    max: 2.0,
    step: 0.05,
    defaultValue: 1.0,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): controls disc size.
  granularityParam(),
];

// scheme-mode: indexed
export const orphismDiscs: PatternGenerator = {
  name: 'orphism-discs',
  displayName: 'Orphism Disc Rhythm',
  description: 'Overlapping concentric colour discs pulsing in simultaneous contrast, the rhythmic prismatic circles of Delaunay\'s Orphism set vibrating side by side.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ringCount')));
    const discSpacing = getParam(options, paramDefs, 'discSpacing');

    const minDim = Math.min(width, height);
    // Base disc radius scales inversely with granularity (higher gran = more, smaller discs)
    const discRadius = minDim * 0.4 / granularity;
    const step = discRadius * discSpacing;

    // Place discs on a loose grid covering the canvas
    const cols = Math.ceil(width / step) + 2;
    const rows = Math.ceil(height / step) + 2;
    const startX = -(step * 0.5);
    const startY = -(step * 0.5);

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        // Slight jitter per disc center to break grid rigidity
        const jx = (rand() - 0.5) * step * 0.25;
        const jy = (rand() - 0.5) * step * 0.25;
        const cx = startX + col * step + jx;
        const cy = startY + row * step + jy;

        // Skip discs that are entirely outside canvas
        if (cx + discRadius < -discRadius || cx - discRadius > width + discRadius) continue;
        if (cy + discRadius < -discRadius || cy - discRadius > height + discRadius) continue;

        // Choose a color offset for this disc
        const baseColorIdx = Math.floor(rand() * fgColors.length);

        // Draw concentric rings from outermost inward
        for (let ring = 0; ring < ringCount; ring++) {
          const r = discRadius * (1 - ring / ringCount);
          if (r <= 0) continue;
          const colorIdx = (baseColorIdx + ring) % fgColors.length;
          ctx.fillStyle = fgColors[colorIdx];
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
