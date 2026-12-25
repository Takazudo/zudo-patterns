import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Flame Height',
    min: 8,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'flickerCycles',
    label: 'Flicker Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * flame-zigzag-flicker — tall flame-stitch zigzag columns whose tips flicker
 * brighter and dimmer out of sync, evoking a row of candle flames guttering on
 * a Bargello/flame-stitch lattice.
 *
 * Motion: each column's brightness is a sine of loopPhase plus a FIXED per-column
 * phase offset (chosen once via structural rand at build time, never advanced for
 * motion), so columns flicker independently yet the whole field loops seamlessly.
 */
// scheme-mode: monochrome-blend — a base flame hue flickering toward a hot tint
export const flameZigzagFlicker: PatternGenerator = {
  name: 'flame-zigzag-flicker',
  displayName: 'Flame Zigzag Flicker',
  description: 'Tall flame-stitch zigzag columns whose tips gutter brighter and dimmer out of sync, like a row of candle flames flickering',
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
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const flickerCycles = Math.round(getParam(options, paramDefs, 'flickerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const rand = options.rand;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const base = palette[0];
    const hot = palette[1 % palette.length];

    // Granularity scales column width: higher = narrower, more flame columns.
    const colWidth = Math.max(6, Math.round(26 / granularity));
    const cols = Math.ceil(width / colWidth) + 4;
    const rowPitch = amplitude + 6;

    // Structural-only rand: one fixed phase offset per column. Fixed count.
    const colPhase: number[] = [];
    for (let c = 0; c < cols + 4; c++) {
      colPhase.push(rand() * Math.PI * 2);
    }

    const phase = loopPhase(options.timeSec, 4, flickerCycles);

    const rows = Math.ceil(height / rowPitch) + 4;
    for (let c = -2; c < cols; c++) {
      const x = c * colWidth;
      const idx = ((c % colPhase.length) + colPhase.length) % colPhase.length;
      const lum = 0.5 + 0.5 * Math.sin(phase + colPhase[idx]);
      ctx.fillStyle = lerpColor(base, hot, lum);
      ctx.beginPath();
      for (let r = -2; r <= rows; r++) {
        const y = r * rowPitch;
        // Flame-stitch: each cell is a tall diamond/zigzag tooth.
        ctx.moveTo(x, y);
        ctx.lineTo(x + colWidth / 2, y - amplitude);
        ctx.lineTo(x + colWidth, y);
        ctx.lineTo(x + colWidth / 2, y + amplitude);
        ctx.closePath();
      }
      ctx.fill();
    }
  },
};
