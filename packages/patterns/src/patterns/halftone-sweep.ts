import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Dot Spacing',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * halftone-sweep — a diagonal scanning bar travels across a halftone screen,
 * fattening the dots it passes over so a bright band of heavy ink rolls through
 * the field like a photocopier scan head. Distinct from any static halftone: the
 * dot-gain is a function of distance to a moving scan line, not a fixed tone map.
 *
 * Motion: the scan band's diagonal position = phase wrapped over the diagonal
 * extent; an integer number of full sweeps over 4s makes t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each dot column picks an fgColor; the swept band brightens them
export const halftoneSweep: PatternGenerator = {
  name: 'halftone-sweep',
  displayName: 'Halftone Sweep',
  description: 'A diagonal scan bar rolls across a halftone screen, fattening every dot it crosses so a band of heavy ink sweeps through like a photocopier scan head',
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
    const spacing = Math.max(4, getParam(options, paramDefs, 'dotSpacing') / granularity);
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const diag = width + height;
    // Scan band travels along the (x+y) diagonal; wraps over [0, diag].
    const bandPos = ((phase / (Math.PI * 2)) % 1) * diag;
    const bandWidth = diag * 0.28;
    const baseR = spacing * 0.18;
    const peakR = spacing * 0.5;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = gx * spacing + spacing / 2;
        const cy = gy * spacing + spacing / 2;
        const d = Math.abs(((cx + cy) % diag) - bandPos);
        const near = Math.max(0, 1 - d / bandWidth);
        const r = baseR + (peakR - baseR) * (near * near);
        ctx.fillStyle = palette[gx % palette.length];
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
