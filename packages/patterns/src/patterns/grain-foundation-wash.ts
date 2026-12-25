import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'grainSize',
    label: 'Grain Resolution',
    min: 16,
    max: 96,
    step: 1,
    defaultValue: 48,
  },
  {
    type: 'slider',
    key: 'grainAmount',
    label: 'Grain Amount',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Granularity multiplies the grain cell density (Noise-based contract).
  granularityParam({ label: 'Grain Granularity' }),
];

/**
 * Grain / noise wash — a clean tonal ramp dusted with fine random grain, the
 * look of film stock or paper texture over a flat base. The underlying ramp
 * guarantees a non-empty full-range field; grain adds per-cell jitter.
 */
// scheme-mode: semantic — base + tint fg tones with random grain jitter
export const grainFoundationWash: PatternGenerator = {
  name: 'grain-foundation-wash',
  displayName: 'Grain Foundation Wash',
  description: 'Smooth tonal ramp dusted with fine film-like grain',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const grainSize = Math.max(8, Math.round(getParam(options, paramDefs, 'grainSize')));
    const grainAmount = getParam(options, paramDefs, 'grainAmount');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Base + tint endpoints; consume rand() unconditionally.
    const baseIdx = Math.floor(rand() * fgColors.length);
    const tintIdx = Math.floor(rand() * fgColors.length);
    const base = fgColors[baseIdx % fgColors.length];
    const tint = fgColors[(tintIdx + 1) % fgColors.length];

    // Grain cell count scaled by granularity.
    const cells = Math.max(8, Math.round(grainSize * granularity));
    const cw = width / cells;
    const ch = height / cells;

    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        // Broad diagonal ramp so the field spans its full range at any size.
        const ramp = ((cx / cells) + (cy / cells)) * 0.5;
        // Per-cell grain jitter — rand() consumed unconditionally.
        const jitter = (rand() - 0.5) * grainAmount;
        const t = Math.min(1, Math.max(0, ramp + jitter));
        ctx.fillStyle = lerpColor(base, tint, t);
        ctx.fillRect(
          Math.floor(cx * cw),
          Math.floor(cy * ch),
          Math.ceil(cw) + 1,
          Math.ceil(ch) + 1,
        );
      }
    }
  },
};
