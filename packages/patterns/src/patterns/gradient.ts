import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { paletteAt, getParam } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs: ParamDef[] = [
  {
    type: 'select',
    key: 'gradientType',
    label: 'Gradient Type',
    options: [
      { value: 0, label: 'Linear' },
      { value: 1, label: 'Radial' },
    ],
    defaultValue: 0,
  },
  // pgen#2190 flow-a: gradientType is a SelectParamDef — never modulatable (excluded
  // at the type level). The two sliders below are exposed:
  //   - angle      → 'stepped'    (int step 15)
  //   - colorStops → 'structural' (explicit; gradient-stop count, see note)
  { type: 'slider', key: 'angle', label: 'Angle', min: 0, max: 360, step: 15, defaultValue: 135 },
  // colorStops = number of palette stops the gradient is built from. Key has no
  // STRUCTURAL_KEY_SUBSTRINGS needle (heuristic → 'stepped'), but changing it
  // rebuilds the gradient (re-seeds stop positions), so pin 'structural'.
  { type: 'slider', key: 'colorStops', label: 'Color Stops', min: 2, max: 5, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  // Middle-stop jitter amplitude — each non-edge stop is shifted by rand()*jitter.
  // Default 0.1 matches the hardcoded (rand()-0.5)*0.1 span. seedRandomize:false.
  { type: 'slider', key: 'stopJitter', label: 'Stop Jitter', min: 0, max: 0.3, step: 0.01, defaultValue: 0.1, advanced: true },
];

/**
 * Gradient — linear or radial gradient using palette colors.
 * Stop positions are slightly jittered via options.rand for an organic feel.
 */
// scheme-mode: indexed — gradient stops shuffle through all fg slots; slot order matters
export const gradient: PatternGenerator = {
  name: 'gradient',
  displayName: 'Gradient',
  description: 'Linear or radial gradient using colors from the active palette',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const gradientType = getParam(options, paramDefs, 'gradientType');
    const angle = getParam(options, paramDefs, 'angle');
    const colorStops = getParam(options, paramDefs, 'colorStops');
    const stopJitter = getParam(options, paramDefs, 'stopJitter');

    // Gather colors: palette[0] as first, then shuffled fg colors
    const colors = [paletteAt(colorScheme, 0), ...shuffleArray(colorScheme.palette.slice(1), rand)];
    const stopCount = Math.min(colorStops, colors.length);

    let grad: CanvasGradient;

    if (gradientType === 0) {
      // Linear gradient
      const rad = (angle * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      // Project from center to edges along the angle
      const halfDiag = Math.sqrt(width * width + height * height) / 2;
      const cx = width / 2;
      const cy = height / 2;
      grad = ctx.createLinearGradient(
        cx - cos * halfDiag,
        cy - sin * halfDiag,
        cx + cos * halfDiag,
        cy + sin * halfDiag,
      );
    } else {
      // Radial gradient from center
      const maxRadius = Math.sqrt(width * width + height * height) / 2;
      grad = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, maxRadius);
    }

    // Add color stops with slight jitter for organic feel
    for (let i = 0; i < stopCount; i++) {
      const basePosition = stopCount > 1 ? i / (stopCount - 1) : 0;
      // Jitter middle stops slightly (keep first and last at 0 and 1)
      let position = basePosition;
      if (i > 0 && i < stopCount - 1) {
        const jitter = (rand() - 0.5) * stopJitter;
        position = Math.max(0.01, Math.min(0.99, basePosition + jitter));
      }
      grad.addColorStop(position, colors[i % colors.length]);
    }

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  },
};
