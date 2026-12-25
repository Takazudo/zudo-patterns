import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hops',
    label: 'Route Hops',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'routeCycles',
    label: 'Route Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * router-hop-pulse — staircase routing paths of orthogonal hops between routers,
 * with a bright pulse cascading hop-by-hop along each path like a traceroute probe.
 *
 * Motion: the active-hop highlight advances along each path with the loop phase,
 * completing an integer number of full traversals over 4s (loopPhase).
 */
// scheme-mode: indexed — idle hop links one fg, the active hop pulse another
export const routerHopPulse: PatternGenerator = {
  name: 'router-hop-pulse',
  displayName: 'Router Hop Pulse',
  description: 'Orthogonal staircase routes link routers in rows while a bright pulse cascades hop by hop down each path, echoing a traceroute probe advancing through the network',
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
    const hops = Math.round(getParam(options, paramDefs, 'hops'));
    const routeCycles = Math.round(getParam(options, paramDefs, 'routeCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const linkColor = palette[0];
    const pulseColor = palette[1 % palette.length];
    const routerColor = palette[2 % palette.length];

    const hopCount = Math.max(3, Math.round(hops * granularity));
    const pathCount = Math.max(2, Math.round(hopCount * 0.6));
    const rowH = height / pathCount;
    const stepX = width / hopCount;

    const phase = loopPhase(options.timeSec, 4, routeCycles);
    const frac = phase / (2 * Math.PI);

    const r = Math.min(rowH, stepX) * 0.16;
    ctx.lineWidth = Math.max(1, r * 0.6);

    for (let p = 0; p < pathCount + 4; p++) {
      const baseY = p * rowH + rowH / 2;
      // rand: fixed per-path vertical jog amounts (one per hop), drawn in fixed count.
      const jogs: number[] = [];
      for (let h = 0; h <= hopCount; h++) jogs.push((rand() - 0.5) * rowH * 0.5);

      // Draw the orthogonal staircase path.
      const pts: { x: number; y: number }[] = [];
      for (let h = 0; h <= hopCount; h++) {
        pts.push({ x: h * stepX, y: baseY + jogs[h] });
      }
      ctx.strokeStyle = withAlpha(linkColor, 0.5);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let h = 1; h < pts.length; h++) {
        ctx.lineTo(pts[h].x, pts[h - 1].y);
        ctx.lineTo(pts[h].x, pts[h].y);
      }
      ctx.stroke();

      // Active hop pulse: which hop segment is lit, advancing with phase.
      const activeF = (frac + p / pathCount) % 1;
      const activeHop = Math.floor(activeF * hopCount);
      const a = pts[activeHop];
      const b = pts[Math.min(activeHop + 1, hopCount)];
      ctx.strokeStyle = pulseColor;
      ctx.lineWidth = Math.max(1.5, r * 1.1);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.lineWidth = Math.max(1, r * 0.6);

      // Routers at every hop node.
      for (let h = 0; h <= hopCount; h++) {
        ctx.fillStyle = routerColor;
        ctx.fillRect(pts[h].x - r, pts[h].y - r, r * 2, r * 2);
      }
    }
  },
};
