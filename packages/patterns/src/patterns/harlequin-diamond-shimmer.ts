import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'diamondW',
    label: 'Diamond Width',
    min: 12,
    max: 64,
    step: 1,
    defaultValue: 34,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'Diamond Color',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * harlequin-diamond-shimmer — the harlequin lozenge lattice (alternating filled
 * diamonds) where a bright diagonal shimmer band sweeps across the field: each
 * filled diamond's color lerps toward a highlight based on its diagonal position
 * versus a traveling wavefront, so a glint of light rolls over the argyle-like
 * diamonds. The lattice is static; only the per-diamond highlight travels.
 * Distinct from the static harlequin and from argyle-pulse-glow (a uniform global
 * pulse) — here the highlight is a DIRECTIONAL sweep across diamonds.
 */
// scheme-mode: minimal-2 — bg + one diamond color highlighted by a traveling shimmer band
export const harlequinDiamondShimmer: PatternGenerator = {
  name: 'harlequin-diamond-shimmer',
  displayName: 'Harlequin Diamond Shimmer',
  description: 'A harlequin diamond lattice over which a bright diagonal glint sweeps, lighting each lozenge in turn as the shimmer rolls across',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const dw = getParam(options, paramDefs, 'diamondW') / granularity;
    const dh = dw; // square lozenge cells
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];
    const highlight = fgColors[wrapIndex(fgColorIndex + 1, fgColors.length)];

    // phase wraps whole turns over the loop → the traveling shimmer is seamless.
    const phase = loopPhase(options.timeSec, 4, shimmerCycles);

    const cols = Math.ceil(width / dw) + 4;
    const rows = Math.ceil(height / (dh / 2)) + 4;

    for (let row = -2; row < rows; row++) {
      // Offset every other row by half a diamond to interlock the lozenges.
      const rowOffset = (row % 2 === 0) ? 0 : dw / 2;
      const cy = row * (dh / 2);
      for (let col = -2; col < cols; col++) {
        const cx = col * dw + rowOffset;
        // Harlequin: fill only alternating lozenges.
        if ((row + col) % 2 !== 0) continue;
        // Diagonal coordinate vs the traveling wavefront → smooth glint band.
        const diag = (cx + cy) / (dw * 3);
        const t = (Math.sin(diag * Math.PI * 2 - phase) + 1) / 2;
        ctx.fillStyle = lerpColor(fg, highlight, t * t);
        ctx.beginPath();
        ctx.moveTo(cx, cy - dh / 2);
        ctx.lineTo(cx + dw / 2, cy);
        ctx.lineTo(cx, cy + dh / 2);
        ctx.lineTo(cx - dw / 2, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
