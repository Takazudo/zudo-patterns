import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cell',
    label: 'Orbit Spacing',
    min: 26,
    max: 56,
    step: 1,
    defaultValue: 38,
  },
  {
    type: 'slider',
    key: 'dots',
    label: 'Dots Per Orbit',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'orbitCycles',
    label: 'Orbit Cycles',
    min: 1,
    max: 3,
    // Odd-only (1 or 3): an even cycle count makes a 2s half-loop coincide with
    // a whole sub-period, freezing the apparent motion at the loop midpoint.
    step: 2,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * orbiting-dot-ring — a grid of faint guide rings, each carrying small satellite
 * dots that revolve around the ring's center, like electrons tracing fixed orbits.
 *
 * Motion: each dot's angle advances with loopPhase; alternating rings spin in
 * opposite directions. Integer cycles keep the orbit closed at t=0 ≡ t=4s.
 */
// scheme-mode: indexed — alternating orbit cells cycle through palette colors
export const orbitingDotRing: PatternGenerator = {
  name: 'orbiting-dot-ring',
  displayName: 'Orbiting Dot Ring',
  description: 'A grid of faint guide rings each carrying satellite dots that revolve around their centers, alternate rows spinning in opposite directions',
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
    const baseCell = getParam(options, paramDefs, 'cell');
    const dots = Math.round(getParam(options, paramDefs, 'dots'));
    const orbitCycles = Math.round(getParam(options, paramDefs, 'orbitCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity tightens orbit spacing: bigger granularity = closer orbits.
    const cell = Math.max(14, baseCell / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, orbitCycles);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const orbitR = cell * 0.32;
    const dotR = Math.max(1.4, cell * 0.08);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + ox + cell / 2;
        const cy = r * cell + oy + cell / 2;
        const dir = (r + c) % 2 === 0 ? 1 : -1;
        const color = palette[((c + r) % palette.length + palette.length) % palette.length];

        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.18;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, orbitR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;

        ctx.fillStyle = color;
        for (let d = 0; d < dots; d++) {
          const a = dir * phase + (d / dots) * Math.PI * 2;
          const dx = cx + Math.cos(a) * orbitR;
          const dy = cy + Math.sin(a) * orbitR;
          // Graded "comet" sizes per dot make the orbiting cluster asymmetric,
          // so any rotation (incl. a half-turn) genuinely shifts the pixels.
          const size = dotR * (0.55 + 0.9 * (d / dots));
          ctx.beginPath();
          ctx.arc(dx, dy, size, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
