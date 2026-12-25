import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of hanging pearl strands across the width at granularity 1.
  { type: 'slider', key: 'strands', label: 'Strands', min: 8, max: 30, step: 1, defaultValue: 16 },
  // Pearl bead radius relative to the strand spacing.
  { type: 'slider', key: 'pearlScale', label: 'Pearl Size', min: 0.2, max: 0.5, step: 0.02, defaultValue: 0.34 },
  // Sideways sway amplitude of each strand (fraction of spacing).
  { type: 'slider', key: 'sway', label: 'Sway', min: 0, max: 0.8, step: 0.05, defaultValue: 0.35 },
  // Granularity divides strand spacing: higher = more, finer strings.
  granularityParam({ label: 'String Density' }),
];

/**
 * Pearl String Curtain — vertical strands of evenly-spaced round beads draped
 * top to bottom, each strand gently swaying so the whole reads as a beaded
 * curtain. The pearl-strings motif: ornamental, vertical, jewel-like.
 */
// scheme-mode: semantic — bg base with fg-colored pearl strands
export const pearlStringCurtain: PatternGenerator = {
  name: 'pearl-string-curtain',
  displayName: 'Pearl String Curtain',
  description: 'Vertical strands of evenly-spaced round beads draped like a swaying pearl curtain',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const strands = getParam(options, paramDefs, 'strands');
    const pearlScale = getParam(options, paramDefs, 'pearlScale');
    const sway = getParam(options, paramDefs, 'sway');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Tiling: divide spacing by granularity (higher = more strands).
    const spacing = Math.max(3, width / strands / granularity);
    const pearlR = spacing * pearlScale;
    const beadGap = spacing; // square bead pitch down each strand
    const nStrands = Math.ceil(width / spacing) + 4;
    const nBeads = Math.ceil(height / beadGap) + 4;

    const start = Math.floor(rand() * fgColors.length);

    for (let s = -2; s < nStrands; s++) {
      const baseX = s * spacing + spacing / 2;
      // Per-strand phase so sway differs strand to strand (rand() always consumed).
      const phase = rand() * Math.PI * 2;
      ctx.fillStyle = fgColors[(start + ((s % fgColors.length) + fgColors.length)) % fgColors.length];
      for (let b = -2; b < nBeads; b++) {
        const y = b * beadGap + beadGap / 2;
        const x = baseX + Math.sin(y / spacing + phase) * sway * spacing;
        if (x < -spacing || x > width + spacing || y < -beadGap || y > height + beadGap) continue;
        ctx.beginPath();
        ctx.arc(x, y, pearlR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
