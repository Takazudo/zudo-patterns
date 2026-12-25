import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Dot Spacing',
    min: 7,
    max: 24,
    step: 1,
    defaultValue: 13,
  },
  {
    type: 'slider',
    key: 'bloomCycles',
    label: 'Bloom Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * dot-gain-bloom — a halftone screen where concentric rings of "dot gain" bloom
 * outward from the center: a soft front of fattened dots expands like ink spreading
 * into wet paper, then resets. Distinct from radial halftone (static tone-by-radius):
 * here the heavy-ink radius is a moving wavefront, not a fixed gradient.
 *
 * Motion: the bloom front radius = phase wrapped over the diagonal; dots within a
 * soft shell of the front fatten. Integer cycles over 4s → t=0 ≡ t=4s.
 */
// scheme-mode: indexed — dots tint by ring index through fgColors
export const dotGainBloom: PatternGenerator = {
  name: 'dot-gain-bloom',
  displayName: 'Dot Gain Bloom',
  description: 'Concentric rings of fattened halftone dots bloom outward from the center like ink spreading into wet paper, a dot-gain front expanding then resetting each loop',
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
    const bloomCycles = Math.round(getParam(options, paramDefs, 'bloomCycles'));

    const phase = loopPhase(options.timeSec, 4, bloomCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const maxRad = Math.hypot(width, height) / 2;
    const front = ((phase / (Math.PI * 2)) % 1) * maxRad;
    const shell = maxRad * 0.35;

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const baseR = spacing * 0.18;
    const peakR = spacing * 0.5;

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = gx * spacing + spacing / 2;
        const py = gy * spacing + spacing / 2;
        const dist = Math.hypot(px - cx, py - cy);
        const near = Math.max(0, 1 - Math.abs(dist - front) / shell);
        const r = baseR + (peakR - baseR) * (near * near);
        const ring = Math.floor(dist / spacing);
        ctx.fillStyle = palette[ring % palette.length];
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
