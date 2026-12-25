import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Crest Columns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * kiri-mon-sway — the kiri (paulownia) crest used by the Japanese government and
 * the Toyotomi: three upright flower-spikes over a fan of leaves. The spikes
 * sway side-to-side as if in a breeze.
 *
 * Motion: each crest's spikes tilt by `sin(phase + offset)` (single cycle over
 * 4s), so the sway at t=0 repeats at t=4s — seamless.
 */
// scheme-mode: indexed — leaves and blossoms drawn from fgColors
export const kiriMonSway: PatternGenerator = {
  name: 'kiri-mon-sway',
  displayName: 'Kiri Mon Sway',
  description: 'A grid of paulownia kiri crests, each fan of leaves topped by three flower-spikes that sway gently side to side as in a breeze',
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
        const u = Math.min(cellW, cellH) * 0.42;
        const leafCol = lerpColor(palette[(r + c) % palette.length], bg, 0.1);
        const bloomCol = lerpColor(palette[(r + c + 1) % palette.length], bg, 0.05);

        // Three fan leaves spreading from a low point.
        ctx.fillStyle = leafCol;
        const fanAngles = [-0.55, 0, 0.55];
        for (const fa of fanAngles) {
          ctx.save();
          ctx.translate(cx, cy + u * 0.35);
          ctx.rotate(fa);
          ctx.beginPath();
          ctx.ellipse(0, -u * 0.45, u * 0.22, u * 0.6, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Three flower spikes that sway.
        const sway = Math.sin(phase + (r * 0.6 + c * 0.9)) * 0.32;
        const spikes = [-0.4, 0, 0.4];
        let si = 0;
        for (const sx of spikes) {
          const lean = sway * (1 - Math.abs(sx) * 0.4);
          const baseX = cx + sx * u * 0.8;
          const baseY = cy - u * 0.05;
          ctx.fillStyle = bloomCol;
          const blooms = si === 1 ? 4 : 3;
          for (let b = 0; b < blooms; b++) {
            const t = b / blooms;
            const px = baseX + lean * u * 0.9 * t;
            const py = baseY - t * u * 0.95;
            ctx.beginPath();
            ctx.arc(px, py, u * (0.13 - t * 0.05), 0, Math.PI * 2);
            ctx.fill();
          }
          si++;
        }
      }
    }
  },
};
