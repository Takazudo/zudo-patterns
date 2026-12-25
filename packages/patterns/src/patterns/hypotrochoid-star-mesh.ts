import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Hypotrochoid: a circle rolling INSIDE a fixed one. R/r sets the star points.
  { type: 'slider', key: 'fixedTeeth', label: 'Fixed Teeth (R)', min: 4, max: 14, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'rollTeeth', label: 'Rolling Teeth (r)', min: 1, max: 7, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'penDistance', label: 'Pen Distance', min: 0.4, max: 1.8, step: 0.05, defaultValue: 1.1 },
  // Overlaid copies rotated to mesh the star points into a dense web.
  { type: 'slider', key: 'meshCount', label: 'Mesh Count', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.4 },
  // granularity (pgen#2095, B-type) scales the star radius about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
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
 * Hypotrochoid star mesh — star-shaped hypotrochoid curves (a circle rolling
 * INSIDE a fixed one) overlaid as rotated copies so the star points mesh into a web.
 */
// scheme-mode: semantic — bg + hypotrochoid mesh from fg pool
export const hypotrochoidStarMesh: PatternGenerator = {
  name: 'hypotrochoid-star-mesh',
  displayName: 'Hypotrochoid Star Mesh',
  description: 'Rotated hypotrochoid star curves meshed into a dense web',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const fixedTeeth = getParam(options, paramDefs, 'fixedTeeth');
    const rollTeeth = getParam(options, paramDefs, 'rollTeeth');
    const penDistance = getParam(options, paramDefs, 'penDistance');
    const meshCount = getParam(options, paramDefs, 'meshCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const R = (Math.min(width, height) / 2) * 0.92 * scale;
    const r = (R * rollTeeth) / fixedTeeth;
    const d = r * penDistance;
    const diff = R - r;

    const revolutions = rollTeeth / gcd(fixedTeeth, rollTeeth);
    const totalAngle = revolutions * Math.PI * 2;
    const area = width * height;
    const steps = Math.max(400, Math.min(4000, Math.floor(area / 14)));
    const dt = totalAngle / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let m = 0; m < meshCount; m++) {
      const rot = (m / meshCount) * ((Math.PI * 2) / fixedTeeth);
      const color = fgColors[(m + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      ctx.strokeStyle = withAlpha(color, alpha);
      const ca = Math.cos(rot);
      const sa = Math.sin(rot);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const px = diff * Math.cos(t) + d * Math.cos((diff / r) * t);
        const py = diff * Math.sin(t) - d * Math.sin((diff / r) * t);
        const x = cx + px * ca - py * sa;
        const y = cy + px * sa + py * ca;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
