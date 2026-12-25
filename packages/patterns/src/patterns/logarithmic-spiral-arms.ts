import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of equiangular spiral arms (galaxy-like).
  { type: 'slider', key: 'armCount', label: 'Arms', min: 2, max: 9, step: 1, defaultValue: 5 },
  // Growth factor b in r = a·e^(b·θ); larger = looser spiral.
  { type: 'slider', key: 'growth', label: 'Growth', min: 0.08, max: 0.4, step: 0.01, defaultValue: 0.18 },
  { type: 'slider', key: 'turns', label: 'Turns', min: 1.5, max: 6, step: 0.25, defaultValue: 3 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.8 },
  // granularity (pgen#2095, B-type) scales the spiral envelope about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65, advanced: true },
];

/**
 * Logarithmic spiral arms — equiangular spirals r = a·e^(b·θ) repeated around the
 * center into armCount evenly-rotated copies, evoking a galaxy or nautilus whorl.
 */
// scheme-mode: semantic — bg + log-spiral arms from fg pool
export const logarithmicSpiralArms: PatternGenerator = {
  name: 'logarithmic-spiral-arms',
  displayName: 'Logarithmic Spiral Arms',
  description: 'Equiangular logarithmic spirals fanned into galaxy-like arms',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const armCount = getParam(options, paramDefs, 'armCount');
    const growth = getParam(options, paramDefs, 'growth');
    const turns = getParam(options, paramDefs, 'turns');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = (Math.min(width, height) / 2) * 1.05 * scale;
    const totalAngle = turns * Math.PI * 2;
    // a so the outer end of the spiral hits maxR: a = maxR / e^(b·totalAngle).
    const a = maxR / Math.exp(growth * totalAngle);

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
        const r = a * Math.exp(growth * t);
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
