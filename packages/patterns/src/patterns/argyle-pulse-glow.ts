import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'diamondSize',
    label: 'Diamond Size',
    min: 14,
    max: 64,
    step: 1,
    defaultValue: 30,
  },
  {
    type: 'slider',
    key: 'glowStrength',
    label: 'Glow Strength',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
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
 * argyle-pulse-glow — an argyle diamond lattice in which a glow pulse radiates
 * outward from the canvas center: each diamond brightens toward an accent as a
 * cosine ring expands through it, so concentric waves of light bloom across the
 * plaid like a stone dropped in a checked pond. The diamond lattice itself is
 * fixed; only the per-diamond glow phase, keyed to its distance from center,
 * animates. Distinct from every square-checker variant (rotated diamond cells,
 * not axis-aligned squares) and from twinkle (a coherent radial ring vs. an
 * out-of-phase scatter).
 */
// scheme-mode: minimal-2 — diamond color + accent glow rippling from center
export const argylePulseGlow: PatternGenerator = {
  name: 'argyle-pulse-glow',
  displayName: 'Argyle Pulse Glow',
  description: 'An argyle diamond lattice with concentric glow rings blooming outward from the center, like a stone dropped in a checked pond',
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
    const size = getParam(options, paramDefs, 'diamondSize') / granularity;
    const glowStrength = getParam(options, paramDefs, 'glowStrength');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const base = fgColors[wrapIndex(fgColorIndex, fgColors.length)];
    const accent = fgColors[wrapIndex(fgColorIndex + 4, fgColors.length)];

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const cx = width / 2;
    const cy = height / 2;
    const half = size / 2;
    const cols = Math.ceil(width / half) + 4;
    const rows = Math.ceil(height / half) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Argyle diamonds tile on a half-offset lattice; fill alternating cells.
        if ((row + col) % 2 !== 0) continue;
        const dxCenter = col * half;
        const dyCenter = row * half;
        const dist = Math.hypot(dxCenter - cx, dyCenter - cy);
        // Expanding ring: glow peaks where the cosine crest currently sits.
        const ring = (1 + Math.cos(dist / size - phase)) / 2;
        ctx.fillStyle = lerpColor(base, accent, ring * glowStrength);
        ctx.beginPath();
        ctx.moveTo(dxCenter, dyCenter - half);
        ctx.lineTo(dxCenter + half, dyCenter);
        ctx.lineTo(dxCenter, dyCenter + half);
        ctx.lineTo(dxCenter - half, dyCenter);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
