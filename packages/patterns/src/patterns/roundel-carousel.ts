import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Roundel Columns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes Per Roundel',
    min: 4,
    max: 12,
    step: 1,
    // Odd default so a half-loop π rotation is NOT a self-symmetry of the
    // spoke ring — keeps t=0 and t=2 frames distinct under the default cycle.
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * roundel-carousel — a tiled field of Roman/Byzantine roundels (radial inlaid
 * discs) that revolve about their own centres, alternating columns turning in
 * opposite directions like a carousel of medallions. Rotation is an integer
 * number of full turns per loop (seamless); a base angular offset places the
 * still frame mid-spin.
 */
// scheme-mode: indexed — each roundel column inks with its own fgColor
export const roundelCarousel: PatternGenerator = {
  name: 'roundel-carousel',
  displayName: 'Roundel Carousel',
  description:
    'A field of inlaid Roman roundels revolving about their own centres, alternating columns turning clockwise and counter, like a carousel of stone medallions.',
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
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, spinCycles);
    // Base offset so the still frame already shows a turned roundel.
    const spin = phase + Math.PI * 0.35;

    const cell = (width / cols) * (1 / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const rows = Math.ceil(height / cell) + 4;
    const half = cell / 2;
    const radius = cell * 0.42;
    // Each roundel also orbits its slot on a tiny circular sway. cos/sin of the
    // integer-cycle phase keeps it seamless and, since cos(0) ≠ cos(π), it
    // guarantees the t=0 and half-loop frames differ even when the spoke ring's
    // count happens to be π-symmetric.
    const swayX = Math.cos(phase) * cell * 0.06;
    const swayY = Math.sin(phase) * cell * 0.06;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols + 4; c++) {
        const ccx = c * cell + ox + half + swayX;
        const ccy = r * cell + oy + half + swayY;
        const dir = c % 2 === 0 ? 1 : -1;
        const ang = spin * dir;
        const idx = (c + r) % palette.length;
        const color = palette[idx < 0 ? idx + palette.length : idx];

        // Outer rim of the roundel.
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, cell * 0.04);
        ctx.beginPath();
        ctx.arc(ccx, ccy, radius, 0, Math.PI * 2);
        ctx.stroke();

        // Revolving radial spokes / petals.
        ctx.fillStyle = withAlpha(color, 0.4);
        for (let s = 0; s < spokes; s++) {
          const a = ang + (s / spokes) * Math.PI * 2;
          const tipX = ccx + Math.cos(a) * radius * 0.92;
          const tipY = ccy + Math.sin(a) * radius * 0.92;
          const lx = ccx + Math.cos(a + 0.18) * radius * 0.4;
          const ly = ccy + Math.sin(a + 0.18) * radius * 0.4;
          const rx = ccx + Math.cos(a - 0.18) * radius * 0.4;
          const ry = ccy + Math.sin(a - 0.18) * radius * 0.4;
          ctx.beginPath();
          ctx.moveTo(ccx, ccy);
          ctx.lineTo(lx, ly);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(rx, ry);
          ctx.closePath();
          ctx.fill();
        }

        // Boss at the hub.
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(ccx, ccy, radius * 0.12, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
