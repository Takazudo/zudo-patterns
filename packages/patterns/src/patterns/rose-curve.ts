import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'numerator', label: 'k Numerator', min: 2, max: 9, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'denominator', label: 'k Denominator', min: 1, max: 6, step: 1, defaultValue: 1 },
  // 'rings' is a concentric-ring repeat-count whose key misses the structural
  // needle list (pgen#2187); heuristic would mis-tag 'stepped'. Pin it 'structural'.
  { type: 'slider', key: 'rings', label: 'Concentric Rings', min: 1, max: 5, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 2.5, step: 0.1, defaultValue: 1.2 },
  // Pattern Granularity Refactor (pgen#2109, B-geo M1): replaces the former global
  // options.zoom. Scale > 1 → the bloom grows past the frame; < 1 → shrinks.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  // EXCLUDED from the modulatable expose-all: the granularity×modulatable parity
  // invariant forbids both flags on one slider. Per-pattern opt-in granularity
  // modulation (pgen#2188) is a separate, deliberate choice — not part of this audit.
  granularityParam({ label: 'Scale' }),
  // [hardcoded-const] Per-ring alpha floor (0.5 + rand*0.4 → baseOpacity + rand*0.4) (pgen#2460).
  // Max capped at 0.6 so baseOpacity + rand()*0.4 ≤ 1.0; values above clip to opaque.
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.5, advanced: true },
  // [hardcoded-const] Global base rotation added to each ring's per-ring rotation (was hardcoded 0) (pgen#2460).
  { type: 'slider', key: 'baseRotation', label: 'Base Rotation', min: 0, max: 6.28, step: 0.05, defaultValue: 0, advanced: true },
];

/**
 * Rhodonea (rose) curves r = cos(k·θ) with a rational k = n/d giving a fixed
 * petal count, drawn as several concentric rings of shrinking radii each in a
 * different palette color and slightly rotated — a radially layered bloom.
 * Smooth filled-stroke petals, distinct from the chord-web `maurer-rose`.
 */
// scheme-mode: semantic — bg + concentric rhodonea rings from fg pool
export const roseCurve: PatternGenerator = {
  name: 'rose-curve',
  displayName: 'Rose Curve',
  description:
    'Flower-like rosettes of looping petals, layered in concentric rings that rotate against one another',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const n = getParam(options, paramDefs, 'numerator');
    const dRaw = getParam(options, paramDefs, 'denominator');
    const d = Math.max(1, dRaw);
    const rings = getParam(options, paramDefs, 'rings');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    // Granularity (pgen#2109) scales the bloom. Default 1 = zoom=1.
    const maxRadius = (Math.min(width, height) / 2) * 0.95 * scale;

    const k = n / d;
    // For rational k=n/d the curve closes after d·π (n,d both odd) or 2·d·π.
    const closeAt = (n % 2 === 1 && d % 2 === 1) ? d * Math.PI : 2 * d * Math.PI;

    const area = width * height;
    const steps = Math.max(360, Math.min(4000, Math.floor(area / 10)));
    const dt = closeAt / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.5, lineWidth * Math.sqrt(scale));
    // Base ring opacity (pgen#2460: exposed slider, was hardcoded 0.5).
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');
    // Global base rotation offset added to each ring's seeded rotation (pgen#2460).
    const baseRotation = getParam(options, paramDefs, 'baseRotation');

    for (let ring = 0; ring < rings; ring++) {
      const ringRadius = maxRadius * (1 - ring / (rings + 0.5));
      const color = fgColors[ring % fgColors.length];
      const alpha = baseOpacity + rand() * 0.4;
      const rot = baseRotation + rand() * Math.PI; // per-ring rotation with global offset
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const theta = i * dt;
        const r = ringRadius * Math.cos(k * theta);
        const x = cx + r * Math.cos(theta + rot);
        const y = cy + r * Math.sin(theta + rot);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
