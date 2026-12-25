import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Limaçon r = a + b·cos(θ). The a/b ratio sets dimpled vs looped vs cardioid.
  { type: 'slider', key: 'aTerm', label: 'A Term', min: 0.2, max: 2, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'bTerm', label: 'B Term', min: 0.4, max: 2, step: 0.05, defaultValue: 1 },
  // Concentric nested limaçons rotated about the center.
  { type: 'slider', key: 'layers', label: 'Layers', min: 1, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.5 },
  // granularity (pgen#2095, B-type) scales the limaçon radius about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
];

/**
 * Limaçon loop nest — nested limaçon-of-Pascal curves r = a + b·cos(θ), each layer
 * rotated by an even fraction so the inner loops/dimples interleave like petals.
 */
// scheme-mode: semantic — bg + nested limaçons from fg pool
export const limaconLoopNest: PatternGenerator = {
  name: 'limacon-loop-nest',
  displayName: 'Limaçon Loop Nest',
  description: 'Nested limaçon curves whose inner loops interleave like petals',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const aTerm = getParam(options, paramDefs, 'aTerm');
    const bTerm = getParam(options, paramDefs, 'bTerm');
    const layers = getParam(options, paramDefs, 'layers');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    // Normalize so the max extent (a + b) maps to ~95% of the half-dimension.
    const norm = (Math.min(width, height) / 2) * 0.95 * scale / (aTerm + bTerm);

    const area = width * height;
    const steps = Math.max(360, Math.min(3600, Math.floor(area / 18)));
    const dt = (Math.PI * 2) / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let layer = 0; layer < layers; layer++) {
      const rot = (layer / layers) * Math.PI * 2;
      const lscale = norm * (1 - layer * 0.12);
      const color = fgColors[(layer + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const r = (aTerm + bTerm * Math.cos(t)) * lscale;
        const ang = t + rot;
        const x = cx + r * Math.cos(ang);
        const y = cy + r * Math.sin(ang);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
