import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // p,q torus-knot winding numbers. p=2,q=3 is the classic trefoil; other coprime
  // pairs trace cinquefoil / (p,q)-torus knots.
  { type: 'slider', key: 'pWind', label: 'Longitude Winds', min: 2, max: 7, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'qWind', label: 'Meridian Winds', min: 3, max: 9, step: 1, defaultValue: 3 },
  // Number of concentric knot copies, each scaled + rotated for a woven nest.
  { type: 'slider', key: 'tiers', label: 'Nested Tiers', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'lineWidth', label: 'Strand Width', min: 1, max: 6, step: 0.5, defaultValue: 2.5 },
  // granularity (pgen#2095, B-type) scales the knot radius about the canvas center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
];

/**
 * Trefoil Knot Weave — parametric (p,q)-torus-knot curves nested in concentric,
 * counter-rotated tiers so their lobes interlace into a braided knotwork. Each tier
 * traces x = (2 + cos(q·t))·cos(p·t), y = (2 + cos(q·t))·sin(p·t) at a shrinking
 * radius, producing an over/under woven medallion distinct from open spirograph traces.
 */
// scheme-mode: semantic — bg + nested knot strands from fg pool
export const trefoilKnotWeave: PatternGenerator = {
  name: 'trefoil-knot-weave',
  displayName: 'Trefoil Knot Weave',
  description: 'Nested torus-knot strands interlacing into a braided trefoil knotwork medallion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const pWind = Math.round(getParam(options, paramDefs, 'pWind'));
    const qWind = Math.round(getParam(options, paramDefs, 'qWind'));
    const tiers = Math.round(getParam(options, paramDefs, 'tiers'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cx = width / 2;
    const cy = height / 2;
    const baseR = (Math.min(width, height) / 2) * 0.92 * scale;
    const baseColorIdx = colorOffset % fgColors.length;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const steps = 720;
    for (let tier = 0; tier < tiers; tier++) {
      // Phase offset and radius shrink per tier so the lobes interlace.
      const phase = (tier / Math.max(1, tiers)) * Math.PI * 2;
      const tierR = baseR * (1 - (tier / (tiers + 1)) * 0.55);
      const color = fgColors[(baseColorIdx + tier) % fgColors.length];
      // Slight per-tier alpha jitter, consumed unconditionally for PRNG stability.
      const alpha = Math.min(1, 0.7 + rand() * 0.3);

      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.lineWidth = Math.max(0.5, (lineWidth * Math.sqrt(scale)) * (1 - tier / (tiers + 2)));
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const t = (s / steps) * Math.PI * 2;
        const radial = 2 + Math.cos(qWind * t + phase);
        const x = cx + (tierR / 3) * radial * Math.cos(pWind * t + phase);
        const y = cy + (tierR / 3) * radial * Math.sin(pWind * t + phase);
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
  },
};
