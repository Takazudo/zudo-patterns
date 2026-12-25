import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'wallWidth',
    label: 'Wall Width',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'traceCycles',
    label: 'Trace Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * maze-glow-trace — a static diagonal maze of slash/backslash wall segments over
 * which a band of glow sweeps, lighting up each wall as the band crosses it. The
 * maze itself never changes; only a travelling brightness front rides across the
 * faint resting walls so the corridors light up in sequence like a scanning beam.
 *
 * Motion: the glow band's centre sweeps across the diagonal extent of the grid an
 * integer number of times over the 4s loop (wrapping seamlessly), so t=0 ≡ t=4s.
 * The sweep position is pre-offset (half a span) so t=0 already sits mid-sweep.
 * rand only seeds the static wall layout; the glow is purely time-driven.
 */
// scheme-mode: indexed — faint resting walls and the bright glow front use distinct fgColors
export const mazeGlowTrace: PatternGenerator = {
  name: 'maze-glow-trace',
  displayName: 'Maze Glow Trace',
  description: 'A band of glow sweeps across a static diagonal maze, lighting each wall segment in sequence like a scanning beam',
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
    const wallWidth = getParam(options, paramDefs, 'wallWidth');
    const traceCycles = Math.round(getParam(options, paramDefs, 'traceCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const restColor = palette[0];
    const glowColor = palette[palette.length > 1 ? 1 : 0];

    // Granularity scales maze cell count.
    const cols = Math.max(2, Math.round(8 * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;
    const lw = Math.max(1, cell * wallWidth * 2);
    const restWall = lerpColor(bg, restColor, 0.5);

    ctx.lineCap = 'round';

    // The sweep travels along a diagonal axis; normalised position per cell is
    // (col+row) over its full range. The glow front advances across that range.
    const span = cols + rows;
    const phase = loopPhase(options.timeSec, 4, traceCycles);
    // Pre-offset half a span so t=0 is already mid-sweep (not at the seam).
    const front = (phase / (2 * Math.PI) + 0.5) * span;
    const bandHalf = span * 0.18;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const x = col * cell;
        const y = row * cell;
        // Wrapped distance of this cell's diagonal coordinate from the glow front.
        let d = Math.abs(((col + row) % span) - (front % span));
        d = Math.min(d, span - d);
        const glow = d < bandHalf ? 1 - d / bandHalf : 0;

        ctx.strokeStyle = glow > 0 ? lerpColor(restWall, glowColor, glow) : restWall;
        ctx.lineWidth = lw * (1 + glow * 0.6);
        ctx.beginPath();
        // Structural rand fixes each cell as a slash or backslash wall.
        if (rand() < 0.5) {
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y + cell);
        } else {
          ctx.moveTo(x + cell, y);
          ctx.lineTo(x, y + cell);
        }
        ctx.stroke();
      }
    }
  },
};
