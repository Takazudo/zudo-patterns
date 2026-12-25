import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rosetteSpacing',
    label: 'Rosette Spacing',
    min: 16,
    max: 48,
    step: 2,
    defaultValue: 28,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Rosette Petals',
    min: 4,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * rosette-pulse-grid — a grid of clean CMYK rosettes (the flower of overlapping
 * process-colour dots). Each rosette's satellite petals pulse outward then back,
 * with the pulse phase staggered across the grid so a radial swell travels over the
 * field like ink density rising and easing.
 *
 * Motion: petal radius = base · (0.6 + 0.4·(1−cos(phase − cellDist))); phase completes
 * integer cycles over 4s (seamless). The cellDist stagger means t=0 already has cells
 * at different pulse points (mid-motion), so still ≠ mid-loop.
 */
// scheme-mode: indexed — centre dot + petals cycle through fgColors per rosette
export const rosettePulseGrid: PatternGenerator = {
  name: 'rosette-pulse-grid',
  displayName: 'Rosette Pulse Grid',
  description: 'A grid of CMYK print rosettes whose satellite petals pulse outward and back, a radial swell of ink density travelling across the field',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(12, getParam(options, paramDefs, 'rosetteSpacing') / granularity);
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    const cols = Math.ceil(width / spacing) + 2;
    const rows = Math.ceil(height / spacing) + 2;
    const cxCanvas = width / 2;
    const cyCanvas = height / 2;
    const maxDist = Math.hypot(cxCanvas, cyCanvas);
    const dotR = spacing * 0.12;
    const orbit = spacing * 0.28;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = gx * spacing + spacing / 2;
        const cy = gy * spacing + spacing / 2;
        // Radial stagger: cells farther from centre pulse later in the cycle.
        const dist = Math.hypot(cx - cxCanvas, cy - cyCanvas) / maxDist;
        const swell = 0.6 + 0.4 * (1 - Math.cos(phase - dist * Math.PI * 2)) / 2;
        const r = orbit * swell;
        // Centre dot.
        ctx.fillStyle = withAlpha(palette[0], 0.85);
        ctx.beginPath();
        ctx.arc(cx, cy, dotR * 1.3, 0, Math.PI * 2);
        ctx.fill();
        // Satellite petals.
        for (let p = 0; p < petals; p++) {
          const a = (p / petals) * Math.PI * 2;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          ctx.fillStyle = withAlpha(palette[(p + 1) % palette.length], 0.7);
          ctx.beginPath();
          ctx.arc(px, py, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
