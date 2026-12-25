import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'nodes',
    label: 'Mesh Nodes',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'travelCycles',
    label: 'Travel Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * packet-burst-mesh — a scattered mesh of nodes joined by near-neighbour edges,
 * with small packet dots bursting from node to node along each edge.
 *
 * Motion: each edge carries a packet whose 0→1 travel parameter is driven by the
 * loop phase, completing an integer number of trips over 4s (seamless).
 */
// scheme-mode: indexed — edges/nodes one fg, travelling packets another
export const packetBurstMesh: PatternGenerator = {
  name: 'packet-burst-mesh',
  displayName: 'Packet Burst Mesh',
  description: 'A scattered node mesh where bright packet dots burst from node to node along connecting edges, visualising traffic hopping across a network fabric',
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
    const nodeCount = Math.round(getParam(options, paramDefs, 'nodes'));
    const travelCycles = Math.round(getParam(options, paramDefs, 'travelCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const edgeColor = palette[0];
    const nodeColor = palette[1 % palette.length];
    const packetColor = palette[2 % palette.length];

    const count = Math.max(4, Math.round(nodeCount * granularity));
    const r = Math.min(width, height) / Math.sqrt(count) * 0.12;

    // Structural node positions (rand consumed in fixed count = count).
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < count; i++) {
      xs.push(rand() * width);
      ys.push(rand() * height);
    }

    // Edges = each node to its nearest following neighbour (deterministic, no rand).
    const phase = loopPhase(options.timeSec, 4, travelCycles);
    const frac = phase / (2 * Math.PI);

    for (let i = 0; i < count; i++) {
      let best = -1;
      let bestD = Infinity;
      for (let j = 0; j < count; j++) {
        if (j === i) continue;
        const d = (xs[i] - xs[j]) ** 2 + (ys[i] - ys[j]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      if (best < 0) continue;

      ctx.strokeStyle = withAlpha(edgeColor, 0.5);
      ctx.lineWidth = Math.max(0.5, r * 0.25);
      ctx.beginPath();
      ctx.moveTo(xs[i], ys[i]);
      ctx.lineTo(xs[best], ys[best]);
      ctx.stroke();

      // Packet travelling along this edge, offset per edge index.
      const t = (frac + i / count) % 1;
      const px = xs[i] + (xs[best] - xs[i]) * t;
      const py = ys[i] + (ys[best] - ys[i]) * t;
      ctx.fillStyle = packetColor;
      ctx.beginPath();
      ctx.arc(px, py, r * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Nodes on top.
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = nodeColor;
      ctx.beginPath();
      ctx.arc(xs[i], ys[i], r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
