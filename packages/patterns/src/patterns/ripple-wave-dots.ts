import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'waveLength',
    label: 'Wave Length',
    min: 20,
    max: 160,
    step: 5,
    defaultValue: 64,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * ripple-wave-dots — a regular dot grid whose dot radii are driven by a single
 * concentric sine wave that travels OUTWARD from the canvas center over time.
 * Each loop, the wavefront sweeps the grid an integer number of times, so dots
 * swell as the ring crosses them and shrink behind it — like a pebble dropped
 * in still water seen through a halftone screen.
 *
 * Motion: the radial phase offset advances by `waveCycles` full turns over the
 * 4s loop (t=0 ≡ t=4s). Distinct from ripple-dots (a static multi-source
 * interference field) — here a single front genuinely propagates with time.
 */
// scheme-mode: indexed — dots cycle through fgColors by grid ring
export const rippleWaveDots: PatternGenerator = {
  name: 'ripple-wave-dots',
  displayName: 'Ripple Wave Dots',
  description: 'A dot grid where a single concentric wavefront travels outward from the center over time, swelling each dot as the ring passes through it',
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
    const waveLength = getParam(options, paramDefs, 'waveLength');
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cx = width / 2;
    const cy = height / 2;

    // Outward-traveling phase: subtract phase so crests move away from center.
    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const k = (2 * Math.PI) / waveLength;
    const maxR = cell * 0.46;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    let ring = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const px = col * cell + ox + cell / 2;
        const py = row * cell + oy + cell / 2;
        const dist = Math.hypot(px - cx, py - cy);
        const s = 0.5 + 0.5 * Math.sin(k * dist - phase);
        const r = maxR * (0.18 + 0.82 * s);
        ctx.fillStyle = palette[ring % palette.length];
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
        ring++;
      }
    }
  },
};
