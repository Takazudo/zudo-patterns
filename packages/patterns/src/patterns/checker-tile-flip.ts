import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileSize',
    label: 'Tile Size',
    min: 8,
    max: 26,
    step: 1,
    defaultValue: 15,
  },
  {
    type: 'slider',
    key: 'flipCycles',
    label: 'Flip Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * checker-tile-flip — a checkerboard of mosaic tiles that flip between two
 * palette colors with a horizontal "card flip": each tile squashes to a thin
 * vertical sliver, swaps color at the midpoint, then expands back out.
 *
 * Motion: a flip progress 0..1 from loopPhase drives each tile's horizontal
 * scale = |cos(progress·π·2)|; the shown color is the A color while the front
 * face is toward us and the B color once the tile has flipped past 90°. The
 * checker parity offsets odd tiles by half a cycle so the board ripples.
 */
// scheme-mode: minimal-2 — tiles flip between two palette colors across the board
export const checkerTileFlip: PatternGenerator = {
  name: 'checker-tile-flip',
  displayName: 'Checker Tile Flip',
  description: 'A checkerboard of tiles that flip like cards, squashing to a sliver, swapping between two palette colors at the midpoint, then expanding back out',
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
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const flipCycles = Math.round(getParam(options, paramDefs, 'flipCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorA = palette[0];
    const colorB = palette[palette.length > 1 ? 1 : 0];

    const ts = Math.max(6, Math.round(tileSize / granularity));
    const gap = Math.max(1, Math.round(ts * 0.1));

    const phase = loopPhase(options.timeSec, 4, flipCycles);

    const cols = Math.ceil(width / ts) + 4;
    const rows = Math.ceil(height / ts) + 4;
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const parity = ((r + c) % 2 + 2) % 2;
        // Odd tiles flip half a cycle out of phase so the board ripples.
        const local = phase + (parity === 0 ? 0 : Math.PI);
        // angle goes 0..2π per cycle; one full flip per cycle.
        const scaleX = Math.abs(Math.cos(local));
        // Front face shown in first/second quarter; back face after 90°.
        const showB = Math.cos(local) < 0;
        const w = Math.max(0.5, (ts - gap) * scaleX);
        const x = c * ts + (ts - gap - w) / 2;
        ctx.fillStyle = showB ? colorB : colorA;
        ctx.fillRect(x, r * ts, w, ts - gap);
      }
    }
  },
};
