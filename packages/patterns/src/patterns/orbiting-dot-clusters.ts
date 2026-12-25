import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cluster Spacing',
    min: 18,
    max: 64,
    step: 2,
    defaultValue: 32,
  },
  {
    type: 'slider',
    key: 'satellites',
    label: 'Satellites per Cluster',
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
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * orbiting-dot-clusters — a lattice of small dot "solar systems": each grid cell
 * holds a fixed central dot ringed by several satellite dots that revolve around
 * it. Alternating clusters spin in opposite directions, so the field reads as a
 * gently churning machine of counter-rotating constellations.
 *
 * Motion: each satellite's angle = baseAngle ± orbitCycles·loopPhase. Integer
 * orbit cycles over the 4s loop returns every satellite to its start (seamless).
 * Distinct from pulse/twinkle — the dots TRANSLATE along circular paths rather
 * than changing size or brightness in place.
 */
// scheme-mode: indexed — centers and satellites cycle through fgColors
export const orbitingDotClusters: PatternGenerator = {
  name: 'orbiting-dot-clusters',
  displayName: 'Orbiting Dot Clusters',
  description: 'A lattice of tiny solar systems where satellite dots revolve around fixed centers, with alternating clusters spinning in opposite directions',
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
    const cell = Math.max(10, getParam(options, paramDefs, 'cellSize') / granularity);
    const satellites = Math.round(getParam(options, paramDefs, 'satellites'));
    const orbitCycles = Math.round(getParam(options, paramDefs, 'orbitCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, orbitCycles);
    const orbitR = cell * 0.3;
    const centerR = Math.max(1.5, cell * 0.1);
    const satR = Math.max(1, cell * 0.07);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cxp = col * cell + ox + cell / 2;
        const cyp = row * cell + oy + cell / 2;
        // Checkerboard parity flips spin direction per neighbouring cluster.
        const dir = ((row + col) & 1) === 0 ? 1 : -1;

        ctx.fillStyle = palette[idx % palette.length];
        ctx.beginPath();
        ctx.arc(cxp, cyp, centerR, 0, Math.PI * 2);
        ctx.fill();

        for (let s = 0; s < satellites; s++) {
          const baseA = (s / satellites) * Math.PI * 2;
          const a = baseA + dir * phase;
          const sx = cxp + Math.cos(a) * orbitR;
          const sy = cyp + Math.sin(a) * orbitR;
          ctx.fillStyle = palette[(idx + s + 1) % palette.length];
          ctx.beginPath();
          ctx.arc(sx, sy, satR, 0, Math.PI * 2);
          ctx.fill();
        }
        idx++;
      }
    }
  },
};
