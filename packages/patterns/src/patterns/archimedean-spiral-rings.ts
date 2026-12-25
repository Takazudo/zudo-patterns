import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Concentric Archimedean spirals, each offset in starting angle.
  { type: 'slider', key: 'spiralCount', label: 'Spirals', min: 1, max: 6, step: 1, defaultValue: 3 },
  // Turns: spacing between successive rings is constant (r = a + b·θ).
  { type: 'slider', key: 'turns', label: 'Turns', min: 3, max: 16, step: 0.5, defaultValue: 9 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.4 },
  // granularity (pgen#2095, B-type) scales ring radius about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Archimedean spiral rings — r = b·θ, evenly-spaced concentric ring spiral(s)
 * sharing a center, each phase-offset so the constant-gap windings interleave.
 */
// scheme-mode: semantic — bg + spiral rings from fg pool
export const archimedeanSpiralRings: PatternGenerator = {
  name: 'archimedean-spiral-rings',
  displayName: 'Archimedean Spiral Rings',
  description: 'Evenly-spaced Archimedean spirals winding as concentric interleaved rings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const spiralCount = getParam(options, paramDefs, 'spiralCount');
    const turns = getParam(options, paramDefs, 'turns');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = (Math.min(width, height) / 2) * 0.98 * scale;
    const totalAngle = turns * Math.PI * 2;
    const b = maxR / totalAngle; // ring spacing = b·2π

    const area = width * height;
    const steps = Math.max(300, Math.min(4500, Math.floor(area / 14)));
    const dt = totalAngle / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let s = 0; s < spiralCount; s++) {
      const phase = (s / spiralCount) * Math.PI * 2;
      const color = fgColors[(s + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const r = b * t;
        const ang = t + phase;
        const x = cx + r * Math.cos(ang);
        const y = cy + r * Math.sin(ang);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
