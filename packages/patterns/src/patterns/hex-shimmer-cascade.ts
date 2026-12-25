import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hexSize',
    label: 'Hex Size',
    min: 8,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'bandCycles',
    label: 'Cascade Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    key: 'shimmerWidth',
    label: 'Shimmer Width',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.28,
    advanced: true,
  },
  granularityParam(),
];

/**
 * hex-shimmer-cascade — a flat-top hexagonal tile grid over which a diagonal
 * band of light sweeps repeatedly from one corner to the opposite, lighting
 * each hex as the band reaches it so a shimmer cascades across the tiling.
 *
 * Motion: a phase advances diagonal position with loopPhase; a hex's brightness
 * is a raised-cosine of (its diagonal coordinate − phase), wrapped over an
 * integer number of spatial periods so the moving band is loop-seamless. rand
 * sets only each hex's fixed base color — never advanced for motion. Distinct
 * from hex-mosaic-pulse (radial pulse from center) and hex-mosaic (static).
 */
// scheme-mode: indexed — hexes keep palette colors; a diagonal shimmer crosses them
export const hexShimmerCascade: PatternGenerator = {
  name: 'hex-shimmer-cascade',
  displayName: 'Hex Shimmer Cascade',
  description: 'A hexagonal tile grid swept by a diagonal band of light that cascades corner-to-corner, brightening each hex as the shimmer passes over it',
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

    const { width, height, rand } = options;
    const hexSize = getParam(options, paramDefs, 'hexSize');
    const bandCycles = Math.round(getParam(options, paramDefs, 'bandCycles'));
    const shimmerWidth = getParam(options, paramDefs, 'shimmerWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales hex footprint: higher granularity = finer hexes.
    const r = Math.max(5, Math.round(hexSize / granularity));
    // Flat-top hex lattice spacing.
    const hStep = r * 1.5;
    const vStep = r * Math.sqrt(3);

    const phase = loopPhase(options.timeSec, 4, bandCycles);
    const sweep = phase / (2 * Math.PI); // 0..1 per cycle

    const cols = Math.ceil(width / hStep) + 4;
    const rows = Math.ceil(height / vStep) + 4;
    // Diagonal coordinate normalised so the band runs over an integer number of
    // periods across the lattice → loop-seamless.
    const diagPeriods = 2;

    const drawHex = (cx: number, cy: number, color: string): void => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const px = cx + r * Math.cos(a);
        const py = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };

    for (let col = -2; col < cols; col++) {
      const cx = col * hStep;
      const yShift = (col & 1) === 0 ? 0 : vStep / 2;
      for (let row = -2; row < rows; row++) {
        const cy = row * vStep + yShift;
        // rand is structural only: fixed per-hex base color, drawn once.
        const base = palette[Math.floor(rand() * palette.length) % palette.length];
        // Diagonal position in lattice units, wrapped to [0,1).
        const d = ((col / Math.max(1, cols) + row / Math.max(1, rows)) * diagPeriods) % 1;
        const dist = Math.abs(((d - sweep) % 1 + 1) % 1 - 0.5) * 2; // 0 at band center
        const within = Math.max(0, 1 - dist / shimmerWidth);
        // Raised cosine pulse for a soft shimmer crest.
        const lift = within > 0 ? 0.5 - 0.5 * Math.cos(Math.PI * within) : 0;
        const color = lift > 0.02 ? lighten(base, lift * 0.6) : darken(base, 0.08);
        drawHex(cx, cy, color);
      }
    }
  },
};
