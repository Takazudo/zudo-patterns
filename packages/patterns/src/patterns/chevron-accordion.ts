import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'thickness',
    label: 'Stroke Thickness',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'foldCycles',
    label: 'Fold Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * chevron-accordion — rows of chevrons whose vertical SPACING expands and
 * contracts like a squeezebox: rows splay apart, then concertina back together,
 * pivoting around the canvas center.
 *
 * Motion: row pitch is modulated by a cosine of loopPhase, with each row offset
 * from center proportionally, producing the accordion fold. Chevron shape is
 * constant — distinct from the breathing (amplitude) member.
 */
// scheme-mode: indexed — each accordion row takes the next palette color
export const chevronAccordion: PatternGenerator = {
  name: 'chevron-accordion',
  displayName: 'Chevron Accordion',
  description: 'Rows of chevrons that splay apart and concertina back together like a squeezebox, pivoting around the canvas center',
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
    const thickness = Math.round(getParam(options, paramDefs, 'thickness'));
    const foldCycles = Math.round(getParam(options, paramDefs, 'foldCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the number of chevron columns per row.
    const cols = Math.max(3, Math.round((width / 30) * granularity));
    const colWidth = width / cols;
    const basePitch = Math.max(12, Math.round(26 / granularity));

    const phase = loopPhase(options.timeSec, 4, foldCycles);
    // Pitch factor oscillates 0.45..1.45 — the accordion squeeze.
    const stretch = 0.95 + 0.5 * Math.cos(phase);

    const cy = height / 2;
    const rows = Math.ceil(height / (basePitch * 0.45)) + 6;

    ctx.lineWidth = thickness;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let r = -Math.floor(rows / 2); r <= Math.floor(rows / 2); r++) {
      const baseY = cy + r * basePitch * stretch;
      if (baseY < -basePitch || baseY > height + basePitch) continue;
      const idx = ((r % palette.length) + palette.length) % palette.length;
      ctx.strokeStyle = palette[idx];
      ctx.beginPath();
      for (let c = 0; c <= cols; c++) {
        const x = c * colWidth;
        const apex = c % 2 === 0 ? baseY : baseY + basePitch * 0.4;
        if (c === 0) ctx.moveTo(x, apex);
        else ctx.lineTo(x, apex);
      }
      ctx.stroke();
    }
  },
};
