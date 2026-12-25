import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridSize',
    label: 'Node Grid',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'blinkCycles',
    label: 'Blink Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * blinking-node-grid — a grid of network status nodes whose brightness blinks in
 * a travelling diagonal wave, like a server rack of activity LEDs firing in turn.
 *
 * Motion: a brightness phase wave sweeps across the grid; the wave advances by an
 * integer number of cycles over 4s so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — connector dots one fg, blinking node LEDs another
export const blinkingNodeGrid: PatternGenerator = {
  name: 'blinking-node-grid',
  displayName: 'Blinking Node Grid',
  description: 'A lattice of network status LEDs blinks in a travelling diagonal wave, each node pulsing bright then dim like a rack of activity indicators',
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
    const gridSize = Math.round(getParam(options, paramDefs, 'gridSize'));
    const blinkCycles = Math.round(getParam(options, paramDefs, 'blinkCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const wireColor = palette[0];
    const ledColor = palette[1 % palette.length];

    const cols = Math.max(3, Math.round(gridSize * granularity));
    const rows = Math.max(3, Math.round((gridSize * height) / width * granularity));
    const cellW = width / cols;
    const cellH = height / rows;
    const r = Math.min(cellW, cellH) * 0.28;

    const phase = loopPhase(options.timeSec, 4, blinkCycles);

    // Faint connecting grid first.
    ctx.strokeStyle = withAlpha(wireColor, 0.35);
    ctx.lineWidth = Math.max(0.5, r * 0.12);
    for (let row = 0; row < rows + 4; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const cx = col * cellW + cellW / 2;
        const cy = row * cellH + cellH / 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + cellW, cy);
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx, cy + cellH);
        ctx.stroke();
      }
    }

    // Blinking nodes: phase per node from diagonal position; rand gives a fixed
    // per-node phase jitter so the wave is organic, not a hard line.
    for (let row = 0; row < rows + 4; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const jitter = rand();
        const cx = col * cellW + cellW / 2;
        const cy = row * cellH + cellH / 2;
        const nodePhase = ((col + row) / (cols + rows)) * Math.PI * 2 + jitter * Math.PI;
        const b = 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(phase - nodePhase));
        ctx.fillStyle = withAlpha(ledColor, b);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
