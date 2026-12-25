import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'innerStop',
    label: 'Clear Radius',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'strength',
    label: 'Darkening Strength',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  // Granularity scales the number of vignette rings (smoothness of falloff).
  granularityParam({ label: 'Falloff Granularity' }),
];

/**
 * Vignette foundation frame — a clear field center fading into a darkened
 * edge, the classic photographic vignette. The base fill is a foreground
 * tone; the corners deepen toward a darker palette color.
 */
// scheme-mode: semantic — center fg tone darkening toward an edge fg color
export const vignetteFoundationFrame: PatternGenerator = {
  name: 'vignette-foundation-frame',
  displayName: 'Vignette Foundation Frame',
  description: 'Clear center fading into darkened edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const innerStop = getParam(options, paramDefs, 'innerStop');
    const strength = getParam(options, paramDefs, 'strength');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Center tone + edge tone; consume rand() unconditionally.
    const centerIdx = Math.floor(rand() * fgColors.length);
    const edgeIdx = Math.floor(rand() * fgColors.length);
    const center = fgColors[centerIdx % fgColors.length];
    const edge = fgColors[(edgeIdx + 1) % fgColors.length];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy) || 1;

    // Fill the whole field with the center tone first (unconditional element).
    ctx.fillStyle = center;
    ctx.fillRect(0, 0, width, height);

    // Concentric rings from outer edge inward darken toward `edge`.
    const rings = Math.max(16, Math.round(72 * granularity));
    for (let i = rings; i >= 0; i--) {
      const r = (i / rings) * maxR;
      const t0 = i / rings;
      // Only darken beyond the clear radius.
      const v = t0 <= innerStop ? 0 : (t0 - innerStop) / (1 - innerStop);
      const t = v * v * strength;
      ctx.fillStyle = lerpColor(center, edge, t);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
