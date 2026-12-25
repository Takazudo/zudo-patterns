import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Rose curve r = cos(k·θ); k = n/d controls petal count. Numerator and
  // denominator promoted so the rosette family (n-petal / star roses) is tunable.
  { type: 'slider', key: 'numerator', label: 'Petal Numerator (n)', min: 1, max: 12, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'denominator', label: 'Petal Denominator (d)', min: 1, max: 7, step: 1, defaultValue: 1 },
  // Concentric rose layers, each scaled down.
  { type: 'slider', key: 'layers', label: 'Layers', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.6 },
  // granularity (pgen#2095, B-type) scales the rose radius about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.62, advanced: true },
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
 * Rhodonea rosette — classic rose curves r = cos((n/d)·θ) layered concentrically.
 * The n/d ratio selects petal count and whether the rose is open or looping.
 */
// scheme-mode: semantic — bg + rose layers from fg pool
export const rhodoneaRosette: PatternGenerator = {
  name: 'rhodonea-rosette',
  displayName: 'Rhodonea Rosette',
  description: 'Layered rose (rhodonea) curves whose n/d ratio sets the petal count',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const numerator = getParam(options, paramDefs, 'numerator');
    const denominator = getParam(options, paramDefs, 'denominator');
    const layers = getParam(options, paramDefs, 'layers');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const baseR = (Math.min(width, height) / 2) * 0.95 * scale;
    const k = numerator / denominator;

    // Period to close the rose: depends on parity of n & d.
    const g = gcd(numerator, denominator);
    const nn = numerator / g;
    const dd = denominator / g;
    const closed = (nn * dd) % 2 === 1 ? dd * Math.PI : dd * 2 * Math.PI;
    const totalAngle = Math.max(Math.PI * 2, closed);

    const area = width * height;
    const steps = Math.max(360, Math.min(4000, Math.floor(area / 16)));
    const dt = totalAngle / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let layer = 0; layer < layers; layer++) {
      const lr = baseR * (1 - layer * 0.22);
      const color = fgColors[(layer + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      const spin = rand() * Math.PI; // per-layer rotation — consumed unconditionally
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const r = lr * Math.cos(k * t);
        const ang = t + spin;
        const x = cx + r * Math.cos(ang);
        const y = cy + r * Math.sin(ang);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
