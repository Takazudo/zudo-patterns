import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Braid Rows',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'scrollCycles',
    label: 'Scroll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * chevron-braid-scroll — a herringbone sennit braid of nested chevrons that
 * scrolls sideways, the zig-zag twist creeping along each woven row.
 *
 * Motion: the chevron crossing phase translates horizontally by an integer
 * number of repeat-units over the 4s loop, tiling onto itself (seamless).
 */
// scheme-mode: indexed — alternating chevron arms take alternating fgColors
export const chevronBraidScroll: PatternGenerator = {
  name: 'chevron-braid-scroll',
  displayName: 'Chevron Braid Scroll',
  description: 'A herringbone sennit braid of nested chevrons that scrolls sideways, the zig-zag twist creeping endlessly along each woven row',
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
    const scrollCycles = Math.round(getParam(options, paramDefs, 'scrollCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, scrollCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const rowH = height / rows;
    // Granularity scales the number of chevron teeth per row.
    const teeth = Math.max(6, Math.floor(10 * granularity)) + 4;
    const stepX = width / teeth;
    const repeats = teeth;
    const xOff = (phase / (2 * Math.PI)) * stepX * scrollCycles;

    ctx.lineWidth = rowH * 0.34;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      const yMid = (r + 0.5) * rowH;
      const dir = r % 2 === 0 ? 1 : -1;
      const color = palette[r % palette.length];
      const accent = palette[(r + 1) % palette.length];
      ctx.strokeStyle = lerpColor(color, accent, 0.2);
      ctx.beginPath();
      for (let i = -1; i <= repeats + 1; i++) {
        const x = i * stepX + (xOff % stepX) - stepX;
        const up = i % 2 === 0;
        const y = yMid + (up ? -rowH * 0.3 : rowH * 0.3) * dir;
        if (i === -1) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
