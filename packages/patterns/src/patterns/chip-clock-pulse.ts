import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pads',
    label: 'Die Pads',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'clockCycles',
    label: 'Clock Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * chip-clock-pulse — a square chip die covered in a grid of bond pads that pulse
 * in concentric clock-phase rings expanding from the die center, like a clock
 * signal propagating outward across the silicon.
 *
 * Motion: the clock phase advances by an integer number of cycles over the 4s loop
 * (loopPhase), so the ring brightness pattern repeats seamlessly at t=4s.
 */
// scheme-mode: indexed — quiet pads one fg, clock-active pads another
export const chipClockPulse: PatternGenerator = {
  name: 'chip-clock-pulse',
  displayName: 'Chip Clock Pulse',
  description: 'A silicon die of bond pads lights in concentric clock-phase rings expanding from its center, visualising a clock edge propagating outward across the chip',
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

    const { width, height, rand } = options;
    const pads = Math.round(getParam(options, paramDefs, 'pads'));
    const clockCycles = Math.round(getParam(options, paramDefs, 'clockCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const padColor = palette[0];
    const activeColor = palette[1 % palette.length];
    const traceColor = palette[2 % palette.length];

    const cols = Math.max(3, Math.round(pads * granularity));
    const rows = Math.max(3, Math.round((pads * height) / width * granularity));
    const cellW = width / cols;
    const cellH = height / rows;
    const padR = Math.min(cellW, cellH) * 0.3;

    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.hypot(cx, cy);

    const phase = loopPhase(options.timeSec, 4, clockCycles);

    for (let row = 0; row < rows + 4; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const px = col * cellW + cellW / 2;
        const py = row * cellH + cellH / 2;
        // rand: fixed per-pad short stub orientation flag.
        const stubVertical = rand() > 0.5;

        // Short connecting stub (static board detail).
        ctx.strokeStyle = withAlpha(traceColor, 0.4);
        ctx.lineWidth = Math.max(0.5, padR * 0.2);
        ctx.beginPath();
        ctx.moveTo(px, py);
        if (stubVertical) ctx.lineTo(px, py + cellH * 0.5);
        else ctx.lineTo(px + cellW * 0.5, py);
        ctx.stroke();

        // Concentric clock ring: brightness from distance-to-center minus phase.
        const dist = Math.hypot(px - cx, py - cy) / maxDist;
        const ring = 0.5 + 0.5 * Math.sin(phase - dist * Math.PI * 2 * 2);
        const active = ring * ring;
        ctx.fillStyle = active > 0.5
          ? withAlpha(activeColor, 0.4 + 0.6 * active)
          : withAlpha(padColor, 0.45);
        ctx.beginPath();
        ctx.arc(px, py, padR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
