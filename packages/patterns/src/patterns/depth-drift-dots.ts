import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  {
    // How many ghost copies trail behind each dot.
    type: 'slider',
    key: 'ghostCopies',
    label: 'Ghost Copies',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    // Drift distance multiplier — base displacement between ghost copies.
    type: 'slider',
    key: 'driftAmount',
    label: 'Drift Amount',
    min: 1,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  {
    // Dot radius as a fraction of cell size.
    type: 'slider',
    key: 'dotScale',
    label: 'Dot Scale',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
  },
  {
    // Per-copy fade — far ghosts dimmer.
    type: 'slider',
    key: 'ghostFade',
    label: 'Ghost Fade',
    min: 0.05,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.2,
  },
  granularityParam(),
];

/**
 * Depth Drift Dots — a dot field where each dot is a short stack of offset
 * ghost copies. Each dot draws a per-dot random "depth" that sets both its
 * drift distance and direction: near dots (large depth) drift far and stay
 * bright, far dots barely drift and fade — a floating bokeh depth field.
 * Each dot's stack is drawn back-to-front (faint trailing ghost first).
 */
// scheme-mode: semantic — bg + per-dot color (depth-faded ghost copies) from fg pool
export const depthDriftDots: PatternGenerator = {
  name: 'depth-drift-dots',
  displayName: 'Depth Drift Dots',
  description: 'A floating bokeh dot field where each dot trails offset ghost copies, drift scaled by per-dot depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const ghostCopies = Math.max(1, Math.round(getParam(options, paramDefs, 'ghostCopies')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / gridDivisions / granularity;
    const driftAmount = getParam(options, paramDefs, 'driftAmount') / granularity;
    const dotScale = getParam(options, paramDefs, 'dotScale');
    const ghostFade = getParam(options, paramDefs, 'ghostFade');

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        // Consume rand UNCONDITIONALLY before any skip/branch.
        const depth = rand();
        const dirAngle = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const jitterX = (rand() * 2 - 1) * cell * 0.15;
        const jitterY = (rand() * 2 - 1) * cell * 0.15;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        // Near dots (high depth) are larger and drift more.
        const baseR = cell * dotScale * (0.5 + depth);
        const drift = driftAmount * (0.2 + depth);
        const dx = Math.cos(dirAngle) * drift;
        const dy = Math.sin(dirAngle) * drift;
        const px = cx + jitterX;
        const py = cy + jitterY;

        // Back-to-front: trailing ghost (g = ghostCopies-1) first/faintest.
        for (let g = ghostCopies - 1; g >= 0; g--) {
          const gx = px - dx * g;
          const gy = py - dy * g;
          const gr = Math.max(0.5, baseR * (1 - g * 0.12));
          const alpha = Math.max(0.12, 1 - g * ghostFade);
          ctx.fillStyle = g === 0 ? color : withAlpha(darken(color, g * 0.08), alpha);
          ctx.beginPath();
          ctx.arc(gx, gy, gr, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
