import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Tilt of each segment tile relative to the ring tangent — the illusion driver.
  { type: 'slider', key: 'tilt', label: 'Segment Tilt', min: 0, max: 1.2, step: 0.05, defaultValue: 0.6 },
  // Number of tilted segments around each ring.
  { type: 'slider', key: 'segments', label: 'Segments', min: 12, max: 64, step: 1, defaultValue: 36 },
];

/**
 * Fraser-spiral illusion — perfectly concentric circles built from short
 * tilted segment tiles (twisted-cord units). The consistent tilt makes the
 * rings appear to wind inward as a single spiral. Drawn outside-in.
 */
// scheme-mode: minimal-2
export const fraserSpiral: PatternGenerator = {
  name: 'fraser-spiral',
  displayName: 'Fraser Spiral',
  description: 'Fraser-spiral illusion: concentric rings of tilted segments that look like a spiral',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tilt = getParam(options, paramDefs, 'tilt');
    const segments = Math.round(getParam(options, paramDefs, 'segments'));

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + 4;

    const ringStep = (maxR / 18) / granularity;
    const rings = Math.ceil(maxR / ringStep) + 1;

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = wrapIndex(aIdx + 1 + Math.floor(rand() * (fgColors.length - 1)), fgColors.length);
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];
    // Global tilt sign per seed so the spiral winds left or right.
    const dir = rand() < 0.5 ? 1 : -1;

    const segW = Math.max(1.5, ringStep * 0.55);

    // Outside-in so inner rings overlay outer ones.
    for (let ri = rings; ri >= 1; ri--) {
      const r = ri * ringStep;
      const segLen = (Math.PI * 2 * r) / segments;
      for (let s = 0; s < segments; s++) {
        const ang = (s / segments) * Math.PI * 2;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (px < -ringStep || px > width + ringStep || py < -ringStep || py > height + ringStep) continue;
        // Tangent angle plus the constant tilt creates the twisted-cord look.
        const tangent = ang + Math.PI / 2;
        const segAngle = tangent + dir * tilt;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(segAngle);
        // Two-tone twisted cord: alternate the half-tile colors per segment.
        ctx.fillStyle = (s % 2 === 0) ? colA : colB;
        ctx.fillRect(-segLen / 2, -segW / 2, segLen / 2, segW);
        ctx.fillStyle = (s % 2 === 0) ? colB : colA;
        ctx.fillRect(0, -segW / 2, segLen / 2, segW);
        ctx.restore();
      }
    }
  },
};
