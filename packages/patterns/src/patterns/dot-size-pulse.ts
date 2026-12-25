import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'maxDot',
    label: 'Max Dot Fill',
    min: 0.2,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.42,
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
 * dot-size-pulse — a uniform dot grid whose every dot inflates and deflates in
 * perfect unison, breathing between near-empty and near-touching. Unlike
 * dot-twinkle (per-dot staggered brightness) the whole field pulses as ONE
 * size wave, so the grid reads as a single rhythmic heartbeat of negative space.
 *
 * Motion: dot radius = maxDot · (0.1 + 0.9·(0.5+0.5·cos(pulseCycles·loopPhase))).
 * Integer pulse cycles over the 4s loop ⇒ t=0 ≡ t=4s (seamless); cos starts the
 * still-frame fully inflated. Color is fixed; only the geometry breathes —
 * distinct from the brightness-driven twinkle.
 */
// scheme-mode: indexed — dots cycle fgColors by row so rows read as bands
export const dotSizePulse: PatternGenerator = {
  name: 'dot-size-pulse',
  displayName: 'Dot Size Pulse',
  description: 'A uniform dot grid that inflates and deflates in perfect unison, breathing between near-empty and almost-touching like a single rhythmic heartbeat',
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
    const cell = Math.max(4, getParam(options, paramDefs, 'cellSize') / granularity);
    const maxDot = getParam(options, paramDefs, 'maxDot');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    // cos so the still-frame (t=0) starts fully inflated and the half-loop
    // (t=durationSec/2) is fully deflated — guarantees t=0 and the mid-loop
    // frame differ while staying seamless (cos is loop-periodic).
    const pulse = 0.5 + 0.5 * Math.cos(phase);
    const r = cell * maxDot * (0.1 + 0.9 * pulse);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    let rowIdx = 0;
    for (let row = -2; row < rows; row++) {
      ctx.fillStyle = palette[rowIdx % palette.length];
      for (let col = -2; col < cols; col++) {
        const px = col * cell + ox + cell / 2;
        const py = row * cell + oy + cell / 2;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
      rowIdx++;
    }
  },
};
