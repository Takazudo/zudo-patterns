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
 * mitsudomoe-spin — a grid of mitsudomoe (three-comma) crests, the classic
 * Japanese taiko / shrine emblem of three interlocking magatama. Each crest
 * spins steadily about its centre.
 *
 * Motion: the whole comma-triad rotates by `phase` (single cycle over 4s), so
 * the orientation at t=0 returns exactly at t=4s — seamless spin.
 */
// scheme-mode: indexed — each comma drawn from fgColors, dimmed toward bg
export const mitsudomoeSpin: PatternGenerator = {
  name: 'mitsudomoe-spin',
  displayName: 'Mitsudomoe Spin',
  description: 'A grid of three-comma mitsudomoe shrine crests, each triad of interlocking magatama spinning steadily about its own centre',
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

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const rad = Math.min(cellW, cellH) * 0.46;
        // Alternate spin direction by checkerboard parity for visual life.
        const dir = (r + c) % 2 === 0 ? 1 : -1;
        const base = phase * dir + (r * 0.7 + c * 1.3);

        for (let k = 0; k < 3; k++) {
          const a = base + (k / 3) * Math.PI * 2;
          const comma = palette[(r + c + k) % palette.length];
          ctx.fillStyle = lerpColor(comma, bg, 0.12);
          // A magatama comma: a fat head spiralling into a thin tail.
          ctx.beginPath();
          for (let s = 0; s <= 24; s++) {
            const t = s / 24;
            const swirl = a + t * Math.PI * 1.15;
            const rr = rad * (1 - t) * 0.5;
            const px = cx + Math.cos(a) * rad * 0.5 * t + Math.cos(swirl) * rr;
            const py = cy + Math.sin(a) * rad * 0.5 * t + Math.sin(swirl) * rr;
            if (s === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fill();
        }
        // Hub dot.
        ctx.fillStyle = lerpColor(palette[(r + c) % palette.length], bg, 0.5);
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.12, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
