import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

// Bessel function J_n(x) approximation using a series/recurrence
// We use a simple numerical approximation via the integral definition
function besselJ(n: number, x: number): number {
  if (Math.abs(x) < 1e-10) return n === 0 ? 1 : 0;
  // Use recurrence relation: J_{n+1}(x) = (2n/x)*J_n(x) - J_{n-1}(x)
  // Start from J0, J1 approximations
  const absX = Math.abs(x);
  // Simple polynomial approximation for small x
  if (absX < 8) {
    let j0 = 1.0;
    let j1 = x / 2;
    // Build up via recurrence
    if (n === 0) return j0;
    if (n === 1) return j1;
    let jPrev = j0;
    let jCurr = j1;
    for (let k = 1; k < n; k++) {
      const jNext = (2 * k / x) * jCurr - jPrev;
      jPrev = jCurr;
      jCurr = jNext;
    }
    return jCurr;
  }
  // Asymptotic approximation for large x
  return Math.sqrt(2 / (Math.PI * absX)) * Math.cos(absX - n * Math.PI / 2 - Math.PI / 4);
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'radialMode',
    label: 'Radial Mode',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'angularMode',
    label: 'Angular Mode',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'lineThickness',
    label: 'Nodal Line Thickness',
    min: 0.02,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
  },
  // B-type granularity: controls mode order (higher = finer nodal pattern)
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: minimal-2
export const drumModes: PatternGenerator = {
  name: 'drum-modes',
  displayName: 'Standing Drum Modes',
  description: 'The Bessel-mode nodal rings and spokes of a vibrating circular drumhead, concentric quiet circles crossed by radial node lines of a resonating membrane.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRadialMode = getParam(options, paramDefs, 'radialMode');
    const angularMode = getParam(options, paramDefs, 'angularMode');
    const lineThickness = getParam(options, paramDefs, 'lineThickness');

    // Scale radial mode with granularity
    const radialMode = Math.max(0, Math.round(baseRadialMode + (granularity - 1) * 2));

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bgG, bb] = hexToRgb(bg);

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.min(width, height) * 0.48;

    // Scale factor: higher granularity stretches the Bessel function to show more rings
    const besselScale = (3 + granularity * 3) / maxR;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const dx = px - cx;
        const dy = py - cy;
        const r = Math.sqrt(dx * dx + dy * dy);
        const theta = Math.atan2(dy, dx);

        // Circular membrane mode: J_m(k_mn * r) * cos(m * theta)
        // where m = angular mode, and we use r scaled by besselScale
        const besselArg = r * besselScale;
        const besselVal = besselJ(angularMode, besselArg);
        const angularVal = Math.cos(angularMode * theta + radialMode * 0.5);
        const mode = besselVal * angularVal;

        // Nodal lines where mode ≈ 0
        const isNodal = Math.abs(mode) < lineThickness;

        const idx = (py * width + px) * 4;
        if (isNodal) {
          data[idx] = fr;
          data[idx + 1] = fg;
          data[idx + 2] = fb;
        } else {
          data[idx] = br;
          data[idx + 1] = bgG;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
