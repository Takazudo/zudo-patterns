import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Star Density',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * batik-truntum-twinkle — the Javanese batik *truntum* motif: a regular lattice
 * of small eight-petalled star-flowers (likened to a sky full of stars) here
 * made to twinkle, each blossom brightening and dimming like a distant star.
 *
 * Motion: a diagonal twinkle wave `sin(phase − (r+c))` sweeps the lattice so
 * blossoms light in sequence; single-cycle phase keeps t=0 ≡ t=4s seamless.
 */
// scheme-mode: indexed — blossom from fgColors, twinkle lerped toward white-ish
export const batikTruntumTwinkle: PatternGenerator = {
  name: 'batik-truntum-twinkle',
  displayName: 'Batik Truntum Twinkle',
  description: 'A lattice of Javanese truntum batik star-blossoms — likened to a starry sky — each eight-petalled flower twinkling brighter then dimmer as a wave sweeps across',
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
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(3, Math.round(density * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 1;
    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols + 1; c++) {
        // Offset alternate rows — truntum's diagonal sett.
        const cx = c * cell + (r % 2 ? cell * 0.5 : 0);
        const cy = (r + 0.5) * cell;
        const petalR = cell * 0.34;
        const blossom = palette[(r * cols + c) % palette.length];
        const accent = palette[(r * cols + c + 1) % palette.length];
        // Diagonal twinkle wave.
        const tw = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.9);

        // Eight petals.
        ctx.fillStyle = lerpColor(lerpColor(blossom, bg, 0.3), accent, tw);
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          const px = cx + Math.cos(a) * petalR * 0.6;
          const py = cy + Math.sin(a) * petalR * 0.6;
          ctx.beginPath();
          ctx.arc(px, py, petalR * (0.28 + 0.12 * tw), 0, Math.PI * 2);
          ctx.fill();
        }
        // Bright center dot.
        ctx.fillStyle = lerpColor(accent, '#ffffff', 0.3 * tw);
        ctx.beginPath();
        ctx.arc(cx, cy, petalR * (0.22 + 0.1 * tw), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
