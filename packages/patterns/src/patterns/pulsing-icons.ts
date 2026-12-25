import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Icon Columns',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

type IconKind = 'dot' | 'ring' | 'diamond';

/**
 * pulsing-icons — a grid of small icon glyphs (filled dots, hollow rings, and
 * diamonds, chosen per cell structurally) that breathe by scaling up and down
 * in unison. Unlike the twinkle field, all icons pulse on a single shared
 * heartbeat, so the whole grid swells and contracts together.
 *
 * Motion: a global sine of loopPhase scales every glyph; integer cycles make
 * t=0 ≡ t=4s (seamless).
 */
// scheme-mode: indexed — each icon cell draws a foreground color by index
export const pulsingIcons: PatternGenerator = {
  name: 'pulsing-icons',
  displayName: 'Pulsing Icons',
  description: 'A grid of mixed glyphs — dots, hollow rings and diamonds — that breathe on one shared heartbeat, swelling and contracting in unison',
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
    const cycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    // cos so the still-frame (t=0) is fully open and the mid-loop frame is
    // contracted — sin would read 0 at both t=0 and the loop midpoint.
    const scale = 0.55 + 0.45 * (0.5 + 0.5 * Math.cos(phase));
    const base = cell * 0.3;
    const kinds: IconKind[] = ['dot', 'ring', 'diamond'];

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < effCols + 2; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        const r = base * scale;
        const kind = kinds[((gx % 3) + (gy % 3) + 6) % 3];
        ctx.fillStyle = palette[(gx + gy * 2 + 11) % palette.length];
        ctx.strokeStyle = ctx.fillStyle;
        if (kind === 'dot') {
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        } else if (kind === 'ring') {
          ctx.lineWidth = Math.max(1, r * 0.32);
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.85, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(cx, cy - r);
          ctx.lineTo(cx + r, cy);
          ctx.lineTo(cx, cy + r);
          ctx.lineTo(cx - r, cy);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
