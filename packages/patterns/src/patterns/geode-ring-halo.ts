import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { lerpColor, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'geodeCount', label: 'Geode Count', type: 'slider', min: 1, max: 12, step: 1, defaultValue: 4 },
  { key: 'ringSpacing', label: 'Ring Spacing', type: 'slider', min: 3, max: 20, step: 1, defaultValue: 7 },
  { key: 'wobble', label: 'Ring Wobble', type: 'slider', min: 0, max: 0.4, step: 0.02, defaultValue: 0.12, advanced: true },
  granularityParam(),
];

/**
 * Geode ring halo — concentric banded rings radiating from geode centers,
 * each band a different mineral color, like the cross-section of a cracked geode.
 */
// scheme-mode: semantic — bg + ring band colors from fg pool
export const geodeRingHalo: PatternGenerator = {
  name: 'geode-ring-halo',
  displayName: 'Geode Ring Halo',
  description: 'Concentric mineral rings radiating from geode cores like cracked-open stone',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const geodeCount = Math.round(getParam(options, paramDefs, 'geodeCount'));
    const ringSpacingParam = getParam(options, paramDefs, 'ringSpacing');
    const wobble = getParam(options, paramDefs, 'wobble');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Granularity scales ring band width (tiling-style: divide by granularity).
    const ringSpacing = (Math.max(width, height) / ringSpacingParam) / granularity;
    const maxR = Math.hypot(width, height);

    interface Geode { x: number; y: number; offset: number; phase: number; }
    const geodes: Geode[] = [];
    const count = Math.max(1, geodeCount);
    for (let i = 0; i < count; i++) {
      geodes.push({
        x: rand() * width,
        y: rand() * height,
        offset: Math.floor(rand() * fgColors.length),
        phase: rand() * Math.PI * 2,
      });
    }
    // Ensure at least one geode is centered for guaranteed coverage.
    geodes[0].x = width / 2;
    geodes[0].y = height / 2;

    for (const geode of geodes) {
      const ringCount = Math.ceil(maxR / ringSpacing) + 1;
      for (let r = ringCount; r >= 1; r--) {
        const radius = r * ringSpacing * (1 + Math.sin(geode.phase + r * 0.5) * wobble);
        const idx = (geode.offset + r) % fgColors.length;
        const next = (idx + 1) % fgColors.length;
        const color = lerpColor(fgColors[idx], fgColors[next], (r % 2) * 0.5);
        ctx.fillStyle = withAlpha(color, 0.85);
        ctx.beginPath();
        ctx.arc(geode.x, geode.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = fgColors[geode.offset % fgColors.length];
      ctx.beginPath();
      ctx.arc(geode.x, geode.y, ringSpacing * 0.6, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
