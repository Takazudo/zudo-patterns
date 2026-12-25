import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Number of concentric rings of tilted segments (before granularity fold).
  { type: 'slider', key: 'rings', label: 'Ring Count', min: 6, max: 40, step: 1, defaultValue: 18 },
  // Segments per ring.
  { type: 'slider', key: 'segments', label: 'Segments', min: 12, max: 96, step: 2, defaultValue: 48 },
  // Tilt of each segment relative to the tangent — the source of the false-spiral illusion.
  { type: 'slider', key: 'tilt', label: 'Segment Tilt', min: 0, max: 1.2, step: 0.05, defaultValue: 0.6 },
];

/**
 * Fraser spiral bands — concentric rings drawn as short tilted twisted-cord
 * segments. The consistent tilt of every segment makes the perfectly circular
 * rings read as a single continuous spiral (the Fraser illusion).
 */
// scheme-mode: minimal-2
export const fraserSpiralBands: PatternGenerator = {
  name: 'fraser-spiral-bands',
  displayName: 'Fraser Spiral Bands',
  description: 'Concentric rings of tilted cord segments that fake a continuous spiral',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rings = Math.max(3, Math.round(getParam(options, paramDefs, 'rings') * granularity));
    const segments = Math.round(getParam(options, paramDefs, 'segments'));
    const tilt = getParam(options, paramDefs, 'tilt');

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const ringStep = maxR / rings;
    const segLen = ringStep * 1.4;
    ctx.lineWidth = Math.max(1, ringStep * 0.4);
    ctx.lineCap = 'round';

    for (let ri = 1; ri <= rings; ri++) {
      const r = ri * ringStep;
      for (let s = 0; s < segments; s++) {
        const a = (s / segments) * Math.PI * 2 + (ri % 2) * (Math.PI / segments);
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        // Tangent direction tilted toward the radial → twisted-cord look.
        const tangent = a + Math.PI / 2 + tilt;
        const hx = (Math.cos(tangent) * segLen) / 2;
        const hy = (Math.sin(tangent) * segLen) / 2;
        ctx.strokeStyle = (s & 1) === 0 ? colA : colB;
        ctx.beginPath();
        ctx.moveTo(px - hx, py - hy);
        ctx.lineTo(px + hx, py + hy);
        ctx.stroke();
      }
    }
  },
};
