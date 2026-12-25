import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'motifScale',
    label: 'Motif Scale',
    min: 1.5,
    max: 4,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    type: 'slider',
    key: 'unfurlCycles',
    label: 'Unfurl Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * damask-sheen-unfurl — damask's reversible figured weave, where a foliate motif
 * reads as satin-lustrous against a matte ground (and vice versa) purely through
 * warp/weft float direction. A diagonal sheen front unfurls across the cloth,
 * flipping which faces of the ogee motif catch the light, so the damask figure
 * seems to surface and recede as the angle of light glides over it.
 *
 * Motion: the sheen front's diagonal position advances an integer number of full
 * traversals over the 4s loop, so the lustre wraps seamlessly (t=0 ≡ t=4s). The
 * motif lattice is static; rand only shuffles the palette. The unfurl is
 * time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — motif vs ground take two fgColors; the diagonal sheen front lerps the lustrous face toward bg
export const damaskSheenUnfurl: PatternGenerator = {
  name: 'damask-sheen-unfurl',
  displayName: 'Damask Sheen Unfurl',
  description: 'A damask foliate motif woven satin-lustrous against a matte ground, with a diagonal sheen front unfurling across the cloth so the figure surfaces and recedes as the light glides over it',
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
    const motifScale = getParam(options, paramDefs, 'motifScale');
    const unfurlCycles = Math.round(getParam(options, paramDefs, 'unfurlCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const motif = palette[0];
    const ground = palette[1 % palette.length];

    // Granularity scales the pixel sampling resolution of the figured weave.
    const cellPx = Math.max(2, Math.round(4 / granularity));
    const cols = Math.ceil(width / cellPx) + 2;
    const rows = Math.ceil(height / cellPx) + 2;

    const minDim = Math.min(width, height);
    const freq = (motifScale * Math.PI * 2) / minDim;

    const phase = loopPhase(options.timeSec, 4, unfurlCycles);
    // Diagonal sheen front position, wrapped 0..1.
    const front = (phase / (2 * Math.PI)) % 1;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cellPx;
        const y = r * cellPx;
        if (x > width || y > height) continue;
        // Ogee damask figure: a symmetric foliate lattice from crossed sinusoids.
        const a = Math.sin(x * freq) * Math.cos(y * freq * 0.8);
        const b = Math.cos((x + y) * freq * 0.5);
        const figure = a * 0.6 + b * 0.4;
        const onMotif = figure > 0;
        const base = onMotif ? motif : ground;
        // Diagonal sheen: how close this pixel is to the unfurling lustre front.
        const diag = ((x + y) / (width + height) - front + 1) % 1;
        const sheen = Math.max(0, 1 - Math.min(diag, 1 - diag) / 0.18);
        // Only the satin-floating face (the motif) takes the lustre.
        const lift = onMotif ? 0.65 * sheen : 0.1 * sheen;
        ctx.fillStyle = lerpColor(base, bg, lift);
        ctx.fillRect(x, y, cellPx + 0.5, cellPx + 0.5);
      }
    }
  },
};
