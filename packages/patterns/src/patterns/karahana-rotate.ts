import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Rosette Columns',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals',
    min: 5,
    max: 10,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * karahana-rotate — karahana ("Chinese flower"), the stylised many-petalled
 * rosette of the karakusa / hosoge tradition seen on lacquer and textiles. Each
 * rosette rotates slowly about its hub.
 *
 * Motion: petal whorl angle advances by `phase` (single cycle over 4s), so the
 * rosette returns to its start orientation at t=4s — seamless rotation.
 */
// scheme-mode: indexed — petals from fgColors, inner whorl an accent
export const karahanaRotate: PatternGenerator = {
  name: 'karahana-rotate',
  displayName: 'Karahana Rotate',
  description: 'A grid of Chinese-flower karahana rosettes, each many-petalled whorl turning slowly about its hub with a counter-rotating inner ring',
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
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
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
        const dir = (r + c) % 2 === 0 ? 1 : -1;
        const spin = phase * dir;

        // Outer petal whorl.
        const outerCol = lerpColor(palette[(r + c) % palette.length], bg, 0.1);
        ctx.fillStyle = outerCol;
        for (let p = 0; p < petals; p++) {
          const a = spin + (p / petals) * Math.PI * 2;
          const px = cx + Math.cos(a) * rad * 0.55;
          const py = cy + Math.sin(a) * rad * 0.55;
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(a);
          ctx.beginPath();
          ctx.ellipse(0, 0, rad * 0.4, rad * 0.2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Counter-rotating inner ring.
        const innerCol = lerpColor(palette[(r + c + 1) % palette.length], bg, 0.05);
        ctx.fillStyle = innerCol;
        const inner = Math.max(4, petals - 2);
        for (let p = 0; p < inner; p++) {
          const a = -spin + (p / inner) * Math.PI * 2;
          const px = cx + Math.cos(a) * rad * 0.28;
          const py = cy + Math.sin(a) * rad * 0.28;
          ctx.beginPath();
          ctx.arc(px, py, rad * 0.12, 0, Math.PI * 2);
          ctx.fill();
        }

        // Hub.
        ctx.fillStyle = lerpColor(palette[(r + c + 2) % palette.length], bg, 0.3);
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.13, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
