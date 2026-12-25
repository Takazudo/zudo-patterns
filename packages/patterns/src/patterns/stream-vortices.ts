import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'vortexCount',
    label: 'Vortex Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'streamCount',
    label: 'Stream Count',
    min: 20,
    max: 200,
    step: 5,
    defaultValue: 80,
  },
  {
    type: 'slider',
    key: 'stepCount',
    label: 'Steps per Stream',
    min: 30,
    max: 300,
    step: 10,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.3,
    max: 2.5,
    step: 0.1,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Stream Ribbon Vortices — Kármán vortex street of alternating-sign point vortices.
 * Streamlines are integrated through the combined flow field of a row of vortices
 * with alternating circulation signs, producing the characteristic staggered swirls.
 */
// scheme-mode: minimal-2
export const streamVortices: PatternGenerator = {
  name: 'stream-vortices',
  displayName: 'Stream Ribbon Vortices',
  description: 'Curling streamlines wrapping a row of alternating vortices, the staggered swirls of a Karman vortex street trailing behind an unseen obstacle.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const vortexCount = Math.floor(getParam(options, paramDefs, 'vortexCount'));
    const streamCount = Math.floor(getParam(options, paramDefs, 'streamCount'));
    const stepCount = Math.floor(getParam(options, paramDefs, 'stepCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    // Vortex positions in a horizontal row with stagger
    const vortexSpacing = width / (vortexCount + 1) / granularity;
    const staggerY = height * 0.15;
    // Strength of each vortex (gamma)
    const gamma = Math.min(width, height) * 0.015 * granularity;

    // Consume rand for vortex position offsets
    const rowY1 = height * 0.35 + rand() * height * 0.15;
    const rowY2 = height * 0.65 - rand() * height * 0.15;

    const vortices: { x: number; y: number; sign: number }[] = [];
    for (let i = 0; i < vortexCount; i++) {
      // Unconditional rand draws for each vortex position
      const jx = (rand() - 0.5) * vortexSpacing * 0.3;
      const sign = (i % 2 === 0) ? 1 : -1;
      // Alternate between two rows (Kármán street)
      const vy = (i % 2 === 0) ? rowY1 : rowY2;
      vortices.push({
        x: (i + 1) * vortexSpacing + jx,
        y: vy,
        sign,
      });
    }

    const dt = 0.3;
    const color = fgColors[0];
    ctx.strokeStyle = withAlpha(color, 0.6);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let s = 0; s < streamCount; s++) {
      // Seed points across the canvas
      const sx = rand() * width;
      const sy = rand() * height;

      ctx.beginPath();
      ctx.moveTo(sx, sy);

      let x = sx;
      let y = sy;
      for (let step = 0; step < stepCount; step++) {
        // Velocity from all vortices (Biot-Savart in 2D)
        let vx = 0;
        let vy = 0;
        for (const v of vortices) {
          const dx = x - v.x;
          const dy = y - v.y;
          const r2 = dx * dx + dy * dy + 1; // +1 to avoid singularity
          const g = v.sign * gamma / (2 * Math.PI * r2);
          vx += -dy * g;
          vy += dx * g;
        }
        // Add a gentle uniform flow from left
        vx += 0.5;
        x += vx * dt;
        y += vy * dt;
        if (x < -20 || x > width + 20 || y < -20 || y > height + 20) break;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
