import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'order',
    label: 'Dragon Order',
    min: 6,
    max: 12,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'unfurlCycles',
    label: 'Unfurl Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

// Build the Heighway dragon turn sequence (R/L) for the given order.
function dragonTurns(order: number): number[] {
  let turns: number[] = [];
  for (let i = 0; i < order; i++) {
    const reversed = turns.slice().reverse().map((t) => -t);
    turns = [...turns, 1, ...reversed];
  }
  return turns;
}

/**
 * dragon-curve-unfurl — the Heighway dragon folding itself out of a single
 * crease: the right-angle path is traced segment by segment, the jagged ribbon
 * visibly snaking across the canvas as if a strip of paper were being unfolded.
 *
 * Motion: a draw-progress 0→1 (integer laps over the 4s loop) reveals the
 * vertices up to that fraction. The dragon grows along its own path and the
 * sawtooth resets cleanly so t=0 ≡ t=4s.
 */
// scheme-mode: indexed — revealed run is colored by segment index into fgColors
export const dragonCurveUnfurl: PatternGenerator = {
  name: 'dragon-curve-unfurl',
  displayName: 'Dragon Curve Unfurl',
  description: 'The Heighway dragon folding out of a single crease, its jagged right-angle ribbon snaking across the canvas like unfolding paper',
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
    const order = Math.round(getParam(options, paramDefs, 'order'));
    const unfurlCycles = Math.round(getParam(options, paramDefs, 'unfurlCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, unfurlCycles);
    // Static (no-time) render shows the FULL unfurled dragon, not the t=0 frame
    // (which reveals only the first segment → a near-blank thumbnail). During
    // animation, progress sweeps 0→1 over each lap as before.
    const progress = options.timeSec === undefined ? 1 : (phase / (2 * Math.PI)) % 1;

    const turns = dragonTurns(order);

    // First trace the full path to get its bounding box, then fit + center it.
    const pts: Array<[number, number]> = [];
    let x = 0;
    let y = 0;
    let angle = 0;
    pts.push([x, y]);
    let minX = 0;
    let maxX = 0;
    let minY = 0;
    let maxY = 0;
    const stepUnit = 1;
    const place = (): void => {
      x += Math.cos(angle) * stepUnit;
      y += Math.sin(angle) * stepUnit;
      pts.push([x, y]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    place();
    for (const t of turns) {
      angle += t * (Math.PI / 2);
      place();
    }

    const bw = maxX - minX || 1;
    const bh = maxY - minY || 1;
    // Granularity scales the fit margin (≥1 dimension honoured).
    const fit = (Math.min(width / bw, height / bh) * 0.82) * granularity;
    const ox = (width - bw * fit) / 2 - minX * fit;
    const oy = (height - bh * fit) / 2 - minY * fit;

    const shown = Math.max(2, Math.floor(pts.length * progress));
    ctx.lineWidth = 1.2;
    ctx.lineJoin = 'round';
    for (let i = 0; i < shown - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      ctx.strokeStyle = palette[(i >> 4) % palette.length];
      ctx.beginPath();
      ctx.moveTo(ax * fit + ox, ay * fit + oy);
      ctx.lineTo(bx * fit + ox, by * fit + oy);
      ctx.stroke();
    }
  },
};
