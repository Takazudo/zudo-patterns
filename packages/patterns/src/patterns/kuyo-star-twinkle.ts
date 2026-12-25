import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Crest Columns',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * kuyo-star-twinkle — the kuyō-mon, a Japanese star crest of one large central
 * disc ringed by eight smaller "stars" (the nine luminaries of esoteric
 * astronomy). The eight outer stars twinkle in sequence around the ring.
 *
 * Motion: each satellite's brightness/size pulses as a wave runs around the
 * ring `sin(phase − k)`; single-cycle phase, so t=0 ≡ t=4s — seamless twinkle.
 */
// scheme-mode: indexed — discs from fgColors, brightened toward accent on twinkle
export const kuyoStarTwinkle: PatternGenerator = {
  name: 'kuyo-star-twinkle',
  displayName: 'Kuyo Star Twinkle',
  description: 'A grid of nine-star kuyo crests, each a central disc ringed by eight satellites that twinkle in a wave chasing around the ring',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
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
    const rows = Math.max(2, Math.floor((height / cellW) * granularity));
    const cellH = height / rows;
    const accent = palette[palette.length > 1 ? 1 : 0];

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const rad = Math.min(cellW, cellH) * 0.46;
        const ringR = rad * 0.66;
        const core = lerpColor(palette[(r + c) % palette.length], bg, 0.1);

        // Eight satellite stars.
        const satCol = lerpColor(palette[(r + c + 1) % palette.length], bg, 0.08);
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2 - Math.PI / 2;
          const px = cx + Math.cos(a) * ringR;
          const py = cy + Math.sin(a) * ringR;
          const tw = 0.5 + 0.5 * Math.sin(phase - k * (Math.PI / 4) - (r + c) * 0.5);
          const sr = rad * (0.16 + 0.12 * tw);
          ctx.fillStyle = lerpColor(satCol, accent, tw * 0.6);
          ctx.beginPath();
          ctx.arc(px, py, sr, 0, Math.PI * 2);
          ctx.fill();
        }

        // Central luminary, gently pulsing on the average phase.
        const cpulse = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.5);
        ctx.fillStyle = lerpColor(core, accent, cpulse * 0.3);
        ctx.beginPath();
        ctx.arc(cx, cy, rad * (0.3 + 0.04 * cpulse), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
