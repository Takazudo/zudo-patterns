import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Epitrochoid: a rolling circle outside a fixed one. R/r teeth ratio sets cusps.
  { type: 'slider', key: 'fixedTeeth', label: 'Fixed Teeth (R)', min: 3, max: 12, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'rollTeeth', label: 'Rolling Teeth (r)', min: 1, max: 6, step: 1, defaultValue: 2 },
  // Pen distance from the rolling-circle center (multiple of r).
  { type: 'slider', key: 'penDistance', label: 'Pen Distance', min: 0.3, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wreathCount', label: 'Wreath Count', min: 1, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.5 },
  // granularity (pgen#2095, B-type) scales the wreath radius about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/** Greatest common divisor (Euclidean). */
function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) {
    [a, b] = [b, a % b];
  }
  return a || 1;
}

/**
 * Epitrochoid gear wreath — epitrochoid curves (a circle rolling OUTSIDE a fixed
 * one) whose R/r teeth ratio sets the cusp count, layered into a gear-toothed wreath.
 */
// scheme-mode: semantic — bg + epitrochoid wreath from fg pool
export const epitrochoidGearWreath: PatternGenerator = {
  name: 'epitrochoid-gear-wreath',
  displayName: 'Epitrochoid Gear Wreath',
  description: 'Epitrochoid curves layered into a cusped gear-toothed wreath',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const fixedTeeth = getParam(options, paramDefs, 'fixedTeeth');
    const rollTeeth = getParam(options, paramDefs, 'rollTeeth');
    const penDistance = getParam(options, paramDefs, 'penDistance');
    const wreathCount = getParam(options, paramDefs, 'wreathCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const R = (Math.min(width, height) / 2) * 0.55 * scale;
    const r = (R * rollTeeth) / fixedTeeth;
    const d = r * penDistance;
    const sum = R + r;

    // Revolutions to close: rollTeeth / gcd(fixed, rolling).
    const revolutions = fixedTeeth / gcd(fixedTeeth, rollTeeth);
    const totalAngle = revolutions * Math.PI * 2;
    const area = width * height;
    const steps = Math.max(400, Math.min(4000, Math.floor(area / 14)));
    const dt = totalAngle / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let w = 0; w < wreathCount; w++) {
      const rot = (w / wreathCount) * (Math.PI / fixedTeeth);
      const color = fgColors[(w + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const px = sum * Math.cos(t) - d * Math.cos((sum / r) * t);
        const py = sum * Math.sin(t) - d * Math.sin((sum / r) * t);
        const ca = Math.cos(rot);
        const sa = Math.sin(rot);
        const x = cx + px * ca - py * sa;
        const y = cy + px * sa + py * ca;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
