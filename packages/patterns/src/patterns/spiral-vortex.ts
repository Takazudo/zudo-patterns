import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Number of radial wedge spokes.
  { type: 'slider', key: 'spokes', label: 'Spokes', min: 6, max: 48, step: 1, defaultValue: 18 },
  // How much the wedges twist as they go inward (vortex strength).
  { type: 'slider', key: 'swirl', label: 'Swirl', min: 0, max: 6, step: 0.1, defaultValue: 2.5 },
];

/**
 * Spiral vortex — radial wedges spiraling into the center, alternating two
 * colors. The wedge boundaries twist with radius, producing a vortex.
 */
// scheme-mode: minimal-2
export const spiralVortex: PatternGenerator = {
  name: 'spiral-vortex',
  displayName: 'Spiral Vortex',
  description: 'Radial wedges spiraling into the center, alternating colors — vortex illusion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const swirl = getParam(options, paramDefs, 'swirl');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + 4;

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    // Radial ring thickness scaled by granularity (higher = fewer, larger rings).
    const ringStep = (maxR / 24) / granularity;
    const rings = Math.ceil(maxR / ringStep) + 1;

    // Draw from outside inward so inner wedges overlay cleanly.
    for (let ri = rings; ri >= 0; ri--) {
      const r0 = ri * ringStep;
      const r1 = r0 + ringStep;
      if (r0 > maxR) continue;
      // Twist offset increases as radius shrinks → vortex.
      const twist = (1 - r0 / maxR) * swirl;
      for (let s = 0; s < spokes; s++) {
        const a0 = (s / spokes) * Math.PI * 2 + twist;
        const a1 = ((s + 1) / spokes) * Math.PI * 2 + twist;
        ctx.fillStyle = (s + ri) % 2 === 0 ? colA : colB;
        ctx.beginPath();
        ctx.arc(cx, cy, r1, a0, a1);
        ctx.arc(cx, cy, r0, a1, a0, true);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
