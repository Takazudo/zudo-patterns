import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loopCount', label: 'Loops', min: 2, max: 7, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 3, step: 0.1, defaultValue: 1.4 },
  { type: 'slider', key: 'penDistance', label: 'Pen Distance', min: 0.3, max: 1.2, step: 0.05, defaultValue: 0.75 },
  // Pattern Granularity Refactor (pgen#2109, B-geo M1): replaces the former global
  // options.zoom. Scale > 1 → rosette grows past the frame; < 1 → shrinks.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  granularityParam({ label: 'Scale' }),
  // Exposed hidden params (pgen#2461): color rotation, nesting tightness, base opacity.
  colorOffsetParam(),
  // Loop nesting shrink factor; each successive loop shrinks by nestingTightness/loopCount.
  // Was hardcoded 0.6. seedRandomize:false keeps default look unchanged.
  { key: 'nestingTightness', label: 'Nesting Tightness', type: 'slider', min: 0.1, max: 1.2, step: 0.05, defaultValue: 0.6, advanced: true },
  // Base opacity for the stroke alpha (alpha = baseOpacity + rand()*0.35).
  // Was hardcoded 0.55. seedRandomize:false keeps default look unchanged.
  { key: 'baseOpacity', label: 'Base Opacity', type: 'slider', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.55, advanced: true },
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
 * Layered spirograph: concentric hypotrochoid AND epitrochoid loops, each with
 * its own integer R/r ratio and pen distance, drawn fully centered (unlike the
 * cropped single-family `guilloche`). Several loops in different palette colors
 * overlap to build a dense rosette web.
 */
// scheme-mode: semantic — bg + each centered spiro loop from fg pool
export const spirograph: PatternGenerator = {
  name: 'spirograph',
  displayName: 'Spirograph',
  description:
    'Intricate looping curves like those drawn with a spirograph toy, layered in palette colors into a hypnotic rosette',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const loopCount = getParam(options, paramDefs, 'loopCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const penDistance = getParam(options, paramDefs, 'penDistance');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const nestingTightness = getParam(options, paramDefs, 'nestingTightness');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    // Granularity (pgen#2109) scales the rosette size — Scale > 1 → loops grow past
    // the frame. Default 1 reproduces the pre-refactor zoom=1 render.
    const baseR = (Math.min(width, height) / 2) * 0.92 * scale;

    // Number of curve samples scaled to canvas area so 64x64 stays cheap but smooth.
    const area = width * height;
    const steps = Math.max(400, Math.min(4000, Math.floor(area / 12)));

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let loop = 0; loop < loopCount; loop++) {
      const epi = rand() < 0.5; // epitrochoid vs hypotrochoid — branch on value, not around rand()
      const nGear = 3 + Math.floor(rand() * 6); // fixed gear teeth ratio numerator
      const dGear = 1 + Math.floor(rand() * 4); // denominator
      const color = fgColors[(loop + colorOffset) % fgColors.length];
      const alpha = baseOpacity + rand() * 0.35;

      // Shrink each successive loop so they nest concentrically.
      const R = baseR * (1 - loop * (nestingTightness / Math.max(1, loopCount)));
      const r = (R * dGear) / (nGear + dGear);
      const d = r * penDistance;

      // Revolutions to close: dGear / gcd(nGear, dGear).
      const revolutions = dGear / gcd(nGear, dGear);
      const totalAngle = revolutions * Math.PI * 2;
      const dt = totalAngle / steps;

      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));
      ctx.beginPath();

      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        let x: number;
        let y: number;
        if (epi) {
          const sum = R + r;
          x = cx + sum * Math.cos(t) - d * Math.cos((sum / r) * t);
          y = cy + sum * Math.sin(t) - d * Math.sin((sum / r) * t);
        } else {
          const diff = R - r;
          x = cx + diff * Math.cos(t) + d * Math.cos((diff / r) * t);
          y = cy + diff * Math.sin(t) - d * Math.sin((diff / r) * t);
        }
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
