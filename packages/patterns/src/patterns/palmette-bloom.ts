import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Palmette Columns',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'fronds',
    label: 'Fan Fronds',
    min: 5,
    max: 13,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'bloomCycles',
    label: 'Bloom Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * palmette-bloom — a tiled grid of anthemion palmettes (the radiating fan of
 * leaves crowning Greek antefixes) whose fronds open and close in unison, the
 * fan spreading wide then folding shut. The open-angle is driven by a cosine of
 * loopPhase so motion is seamless; the phase starts at the half-open midpoint.
 */
// scheme-mode: indexed — each palmette column inks with its own fgColor
export const palmetteBloom: PatternGenerator = {
  name: 'palmette-bloom',
  displayName: 'Palmette Bloom',
  description:
    'A grid of fan-shaped Greek anthemion palmettes whose radiating leaf fronds open wide and fold shut in unison, like stone flowers breathing.',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const fronds = Math.round(getParam(options, paramDefs, 'fronds'));
    const bloomCycles = Math.round(getParam(options, paramDefs, 'bloomCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, bloomCycles);
    // 0.5 + 0.5*sin keeps the fan between fully folded and fully open. The
    // +0.4π base offset means t=0 sits mid-bloom AND, critically, sin(0.4π) ≠
    // sin(π+0.4π) so the still frame (t=0) and the half-loop frame (t=2) differ.
    const openness = 0.5 + 0.5 * Math.sin(phase + Math.PI * 0.4);

    const cell = (width / cols) * (1 / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const rows = Math.ceil(height / cell) + 4;
    const half = cell / 2;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols + 4; c++) {
        const baseX = c * cell + ox + half;
        const baseY = r * cell + oy + cell * 0.82;
        const color = palette[(c + r) % palette.length < 0
          ? ((c + r) % palette.length) + palette.length
          : (c + r) % palette.length];
        ctx.strokeStyle = color;
        ctx.fillStyle = withAlpha(color, 0.35);
        ctx.lineWidth = Math.max(1, cell * 0.03);

        // Fan spread: each frond rotated about the base, sweeping ±spread.
        const spread = (Math.PI * 0.42) * (0.35 + 0.65 * openness);
        const len = cell * 0.42 * (0.7 + 0.3 * openness);
        for (let f = 0; f < fronds; f++) {
          const tt = fronds > 1 ? f / (fronds - 1) : 0.5;
          const ang = -Math.PI / 2 + (tt - 0.5) * 2 * spread;
          const tipX = baseX + Math.cos(ang) * len;
          const tipY = baseY + Math.sin(ang) * len;
          // Curved frond via a quadratic bulge toward the fan centre.
          const midX = baseX + Math.cos(ang) * len * 0.55 + Math.cos(ang + Math.PI / 2) * len * 0.12;
          const midY = baseY + Math.sin(ang) * len * 0.55;
          ctx.beginPath();
          ctx.moveTo(baseX, baseY);
          ctx.quadraticCurveTo(midX, midY, tipX, tipY);
          ctx.stroke();
        }
        // Heart-shaped seed at the base of the palmette.
        ctx.beginPath();
        ctx.ellipse(baseX, baseY + cell * 0.04, cell * 0.07, cell * 0.1, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
