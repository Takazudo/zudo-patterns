import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.15,
    max: 0.45,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * sequential-dot-blink — a dot grid lit by a diagonal band of brightness that
 * sweeps across the field, switching dots on just ahead of it and off behind,
 * like a marquee chase or a scanning indicator panel. Only the dots inside the
 * moving band glow at full color; the rest sit dim.
 *
 * Motion: each dot's lit-ness = a narrow cosine window centered on a diagonal
 * coordinate that scrolls by sweepCycles full widths over the 4s loop (wrapped,
 * so t=0 ≡ t=4s). Distinct from twinkle (random per-dot phases) — here the
 * activation order is a strict, marching diagonal sequence.
 */
// scheme-mode: indexed — lit dots take a fgColor, unlit fade toward bg
export const sequentialDotBlink: PatternGenerator = {
  name: 'sequential-dot-blink',
  displayName: 'Sequential Dot Blink',
  description: 'A dot grid lit by a diagonal band that sweeps across it, switching dots on just ahead and off behind like a marquee chase across an indicator panel',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(4, getParam(options, paramDefs, 'cellSize') / granularity);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const r = cell * dotSize;

    // Diagonal sweep coordinate normalised to [0,1) across width+height.
    const span = width + height;
    // Single band center scrolling 0→1 (×sweepCycles) over the loop.
    const center = (loopPhase(options.timeSec, 4, sweepCycles) / (2 * Math.PI)) % 1;
    // One narrow Gaussian band per pass — a half-loop shift relocates it cleanly.
    const bandWidth = 0.12;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const px = col * cell + ox + cell / 2;
        const py = row * cell + oy + cell / 2;
        // Position along the diagonal, 0..1.
        const diag = (px + py) / span;
        // Wrap-aware distance from this dot to the moving band center.
        let d = Math.abs(diag - center) % 1;
        d = Math.min(d, 1 - d);
        const lit = Math.exp(-(d * d) / (bandWidth * bandWidth));
        ctx.fillStyle = lerpColor(bg, palette[idx % palette.length], 0.12 + 0.88 * lit);
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
        idx++;
      }
    }
  },
};
