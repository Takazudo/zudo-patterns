import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of lines at the SPARSE edge (lowest local frequency), pre-granularity.
    type: 'slider',
    key: 'baseFreq',
    label: 'Base Frequency',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 12,
  },
  {
    // How much faster the frequency runs at the DENSE edge than the sparse edge.
    // The cumulative phase grows as a power curve, so spacing compresses smoothly.
    type: 'slider',
    key: 'sweep',
    label: 'Sweep Strength',
    min: 1,
    max: 8,
    step: 0.1,
    defaultValue: 3.5,
  },
  {
    // Line stroke width as a fraction of the LOCAL spacing, so lines stay
    // proportional as they crowd together (not constant pixels).
    type: 'slider',
    key: 'duty',
    label: 'Line Duty',
    min: 0.1,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.4,
  },
  {
    // 0 = vertical line field swept left→right; 1 = horizontal field swept top→bottom.
    type: 'select',
    key: 'axis',
    label: 'Sweep Axis',
    options: [
      { value: 0, label: 'Horizontal sweep' },
      { value: 1, label: 'Vertical sweep' },
    ],
    defaultValue: 0,
  },
];

/**
 * Frequency Sweep Lines — a chirped line field whose spacing continuously
 * accelerates across the canvas.
 *
 * Lines are placed where a power-curve phase function crosses each integer, so
 * the local frequency rises smoothly from the sparse edge to the dense edge —
 * a variable-frequency (chirp) rhythm rather than the even pitch of ordinary
 * stripes. Stroke width tracks the local spacing so the lines stay proportionate
 * as they crowd. Color cycles by band so the gradient of density reads in hue too.
 */
// scheme-mode: semantic — bg + swept line colors from fg pool
export const frequencySweepLines: PatternGenerator = {
  name: 'frequency-sweep-lines',
  displayName: 'Frequency Sweep Lines',
  description:
    'A chirped line field whose spacing accelerates smoothly from sparse to dense across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweep = getParam(options, paramDefs, 'sweep');
    const duty = getParam(options, paramDefs, 'duty');
    const vertical = Math.round(getParam(options, paramDefs, 'axis')) === 1;

    // Granularity multiplies the band count (count-based: finer field at higher g).
    const baseFreq = Math.max(1, getParam(options, paramDefs, 'baseFreq') * granularity);

    const span = vertical ? height : width;
    const cross = vertical ? width : height;

    // Total bands = integral of the local frequency over the normalized axis.
    // localFreq(u) = baseFreq * (1 + (sweep-1)*u); phase(u) = baseFreq*(u + (sweep-1)*u^2/2).
    const totalBands = Math.ceil(baseFreq * (1 + (sweep - 1) / 2));

    // Invert phase(u) = k for each band index k to get the line position u.
    // Solve baseFreq*( (sweep-1)/2 * u^2 + u ) = k  → quadratic in u.
    const a = (baseFreq * (sweep - 1)) / 2;
    const b = baseFreq;
    const phaseToU = (k: number): number => {
      if (a < 1e-9) return k / b; // linear (no sweep)
      // a*u^2 + b*u - k = 0, positive root
      return (-b + Math.sqrt(b * b + 4 * a * k)) / (2 * a);
    };

    for (let k = 0; k <= totalBands + 2; k++) {
      const u = phaseToU(k);
      const pos = u * span;
      // Local spacing in pixels ≈ derivative of position wrt band index.
      const uNext = phaseToU(k + 1);
      const spacingPx = Math.max(1, (uNext - u) * span);
      const lineW = Math.max(1, spacingPx * duty);

      if (pos < -spacingPx || pos > span + spacingPx) continue;

      ctx.fillStyle = fgColors[k % fgColors.length];
      if (vertical) {
        ctx.fillRect(-2, pos - lineW / 2, cross + 4, lineW);
      } else {
        ctx.fillRect(pos - lineW / 2, -2, lineW, cross + 4);
      }
    }
  },
};
