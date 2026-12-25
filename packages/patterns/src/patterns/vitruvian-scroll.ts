import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Wave Rows',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'curls',
    label: 'Scroll Curls',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'rollCycles',
    label: 'Roll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * vitruvian-scroll — rows of the Vitruvian running-wave (the classical scrolling
 * wave-band of frieze and cornice work) where each comma-shaped curl rolls
 * forward and a bright foam dot rides over its crest, so the whole wave appears
 * to break and travel along the band. The roll completes whole curls per loop.
 */
// scheme-mode: indexed — each wave row strokes in its own fgColor
export const vitruvianScroll: PatternGenerator = {
  name: 'vitruvian-scroll',
  displayName: 'Vitruvian Scroll',
  description:
    'Rows of the classical Vitruvian running-wave whose comma-shaped curls roll forward with a bright foam crest riding each peak, making the frieze wave break and travel.',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const curls = Math.round(getParam(options, paramDefs, 'curls'));
    const rollCycles = Math.round(getParam(options, paramDefs, 'rollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, rollCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const rowH = height / rows;
    const curlCount = Math.max(2, Math.round(curls * granularity));
    const pitch = width / curlCount;
    const shift = (phase / (Math.PI * 2)) * pitch;

    for (let r = 0; r < rows + 4; r++) {
      const cy = r * rowH + rowH / 2;
      if (cy - rowH > height) break;
      const color = palette[r % palette.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, rowH * 0.1);
      ctx.lineCap = 'round';

      const cols = Math.ceil(width / pitch) + 4;
      for (let c = -2; c < cols; c++) {
        const x = c * pitch - shift;
        const amp = rowH * 0.3;
        // Comma-shaped scroll curl.
        ctx.beginPath();
        for (let k = 0; k <= 30; k++) {
          const t = k / 30;
          const ang = t * Math.PI * 1.6;
          const rad = amp * (0.2 + t * 0.8);
          const sx = x + t * pitch + Math.cos(ang) * rad * 0.4;
          const sy = cy - Math.sin(ang) * rad;
          if (k === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        // Foam crest dot rolling over the curl peak.
        const crestT = (0.5 + 0.5 * Math.sin(phase + c)) ;
        const cax = x + crestT * pitch;
        const cay = cy - Math.sin(crestT * Math.PI) * amp;
        ctx.fillStyle = withAlpha(palette[(r + 1) % palette.length], 0.9);
        ctx.beginPath();
        ctx.arc(cax, cay, Math.max(1.5, rowH * 0.09), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
