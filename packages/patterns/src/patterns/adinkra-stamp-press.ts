import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Stamp Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * adinkra-stamp-press — a grid of adinkra gye-nyame style stamps that press down
 * onto the cloth in a traveling wave: as the press wave reaches each stamp it
 * snaps to full ink opacity and a slightly larger imprint, then lifts and fades,
 * mimicking a calabash stamp being dabbed across the fabric.
 *
 * Motion: a sharpened traveling impulse `pow(0.5+0.5·sin, 3)` over the 4s loop;
 * a phase offset puts t=0 mid-press so the still frame differs from later frames,
 * and the pressed stamps at t=0 are pressed again at t=4s (seamless).
 */
// scheme-mode: indexed — stamp ink colour from fgColors, opacity driven by press
export const adinkraStampPress: PatternGenerator = {
  name: 'adinkra-stamp-press',
  displayName: 'Adinkra Stamp Press',
  description: 'A grid of adinkra calabash stamps that press onto the cloth in a traveling wave, each motif snapping to full ink and a larger imprint as the press reaches it then lifting and fading',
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
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / cols;
    // Granularity controls how many stamp rows run down the cloth.
    const rows = Math.max(3, Math.floor((height / cellW) * granularity));
    const cellH = height / rows;

    // Quarter-cycle offset so t=0 is mid-press (not at an impulse zero/peak).
    const phase = loopPhase(options.timeSec, 4, 1) + Math.PI / 2;

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < cols + 4; c++) {
        if (c >= cols) break;
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        // Sharpened press impulse 0..1 traveling diagonally.
        const s = 0.5 + 0.5 * Math.sin(phase - (r + c) * 1.0);
        const press = s * s * s;
        const ink = palette[(r * 2 + c) % palette.length];
        const baseRad = Math.min(cellW, cellH) * 0.4;
        const rad = baseRad * (0.85 + 0.2 * press);

        ctx.fillStyle = withAlpha(ink, 0.25 + 0.75 * press);
        // Concentric gye-nyame style square-in-square stamp.
        ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
        ctx.fillStyle = withAlpha(bg, 0.6);
        ctx.fillRect(cx - rad * 0.62, cy - rad * 0.62, rad * 1.24, rad * 1.24);
        ctx.fillStyle = withAlpha(ink, 0.25 + 0.75 * press);
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.34, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
