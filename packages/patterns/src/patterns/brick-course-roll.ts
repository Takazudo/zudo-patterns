import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'brickHeight',
    label: 'Brick Height',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'rollCycles',
    label: 'Roll Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    key: 'highlightWidth',
    label: 'Highlight Width',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
    advanced: true,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * brick-course-roll — a running-bond brick wall on which a bright highlight band
 * rolls downward course-by-course, while the whole bond steadily drifts sideways
 * so fresh bricks appear to keep laying on at the leading edge of each course.
 *
 * Motion: TWO directional terms (no half-loop symmetry) — a vertical highlight
 * position that travels monotonically downward (wrapped over the course count)
 * and a continuous horizontal bond drift; both advance with loopPhase over an
 * integer number of cycles so t=0 sits mid-motion and t=loop matches t=0. rand
 * is unused for motion. Distinct from brick-color-cycle (palette ramp, no
 * highlight) and brick-lay-on (one-shot reveal).
 */
// scheme-mode: semantic — fixed brick tone with a rolling lighten/darken highlight
export const brickCourseRoll: PatternGenerator = {
  name: 'brick-course-roll',
  displayName: 'Brick Course Roll',
  description: 'A running-bond brick wall down which a bright highlight band rolls course by course while the bond drifts sideways, as if fresh bricks keep laying on',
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
    const brickHeight = getParam(options, paramDefs, 'brickHeight');
    const rollCycles = Math.round(getParam(options, paramDefs, 'rollCycles'));
    const highlightWidth = getParam(options, paramDefs, 'highlightWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const brickColor = palette[wrapIndex(colorOffset, palette.length)];

    // Granularity scales brick footprint: higher granularity = finer bricks.
    const bh = Math.max(4, Math.round(brickHeight / granularity));
    const bw = bh * 2;
    const mortar = Math.max(1, Math.round(bh * 0.18));

    const phase = loopPhase(options.timeSec, 4, rollCycles);
    const sweep = phase / (2 * Math.PI); // 0..1 per cycle

    const rows = Math.ceil(height / bh) + 4;
    const cols = Math.ceil(width / bw) + 4;

    // Horizontal bond drift: continuous sideways scroll, one full brick width per
    // cycle → seamless and directional (kills half-loop self-mapping).
    const drift = sweep * bw;

    for (let r = -2; r < rows; r++) {
      const y = r * bh;
      // Each course's normalised vertical position 0..1 down the wall.
      const courseV = r / Math.max(4, rows);
      // Highlight rolls monotonically downward: distance from the moving band.
      const d = (((courseV - sweep) % 1) + 1) % 1;
      const dist = Math.min(d, 1 - d); // 0 at band, ~0.5 far away
      const lift = Math.max(0, 1 - dist / highlightWidth);
      const courseColor =
        lift > 0.02 ? lighten(brickColor, lift * 0.55) : darken(brickColor, 0.1);

      const rowOffset = (r % 2 === 0 ? 0 : bw / 2) + drift;
      for (let c = -2; c < cols; c++) {
        const x = c * bw + rowOffset;
        ctx.fillStyle = courseColor;
        ctx.fillRect(x, y, bw - mortar, bh - mortar);
      }
    }
  },
};
