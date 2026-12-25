import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Fermat spiral r = c·√θ; armCount mirror-rotates copies of the spiral.
  { type: 'slider', key: 'armCount', label: 'Arms', min: 1, max: 8, step: 1, defaultValue: 3 },
  // Total angular sweep (turns) — more turns = tighter, longer spiral.
  { type: 'slider', key: 'turns', label: 'Turns', min: 2, max: 12, step: 0.5, defaultValue: 6 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.6 },
  // granularity (pgen#2095, B-type) scales the spiral radius about the explicit center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  // Base stroke opacity; draw adds rand()*0.3.
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Fermat spiral bloom — concentric parabolic spirals r = c·√θ radiating from the
 * canvas center, mirror-rotated into armCount symmetric arms to form a floral
 * rosette. Each arm strokes in a palette color.
 */
// scheme-mode: semantic — bg + spiral arms from fg pool
export const fermatSpiralBloom: PatternGenerator = {
  name: 'fermat-spiral-bloom',
  displayName: 'Fermat Spiral Bloom',
  description: 'Parabolic Fermat spirals mirror-rotated into a symmetric floral bloom',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const armCount = getParam(options, paramDefs, 'armCount');
    const turns = getParam(options, paramDefs, 'turns');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = (Math.min(width, height) / 2) * 0.95 * scale;
    const totalAngle = turns * Math.PI * 2;
    // c so that r(totalAngle) === maxR.
    const c = maxR / Math.sqrt(totalAngle);

    const area = width * height;
    const steps = Math.max(300, Math.min(4000, Math.floor(area / 16)));
    const dt = totalAngle / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let arm = 0; arm < armCount; arm++) {
      const phase = (arm / armCount) * Math.PI * 2;
      const color = fgColors[(arm + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const r = c * Math.sqrt(t);
        const a = t + phase;
        const x = cx + r * Math.cos(a);
        const y = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
