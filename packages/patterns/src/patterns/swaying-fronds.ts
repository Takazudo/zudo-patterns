import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fronds',
    label: 'Frond Count',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'leaflets',
    label: 'Leaflets per Frond',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'swayCycles',
    label: 'Sway Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * swaying-fronds — a row of palm/fern fronds rooted along the bottom edge,
 * each a central rachis with paired leaflets, bending side-to-side as if in a
 * breeze. The whole stand shares one sway phase but each frond lags slightly so
 * the wind appears to travel across the canvas.
 *
 * Motion: the bend angle of every frond is `sin(phase + columnLag)`; phase
 * completes integer cycles over the 4s loop, so t=0 and t=4s coincide.
 */
// scheme-mode: indexed — each frond's rachis + leaflets take a rotating fgColor
export const swayingFronds: PatternGenerator = {
  name: 'swaying-fronds',
  displayName: 'Swaying Fronds',
  description: 'Bottom-rooted palm fronds with paired leaflets that bend side-to-side in a travelling breeze, each stalk lagging the next',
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
    const fronds = Math.round(getParam(options, paramDefs, 'fronds'));
    const leaflets = Math.round(getParam(options, paramDefs, 'leaflets'));
    const swayCycles = Math.round(getParam(options, paramDefs, 'swayCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, swayCycles);

    // Granularity stretches the frond length so a coarser knob makes taller, fewer-looking stalks.
    const frondLen = height * 0.85 * Math.min(1.4, granularity);
    const spacing = width / fronds;

    ctx.lineCap = 'round';

    for (let f = 0; f < fronds + 4; f++) {
      if (f >= fronds) break;
      const rootX = spacing * (f + 0.5);
      const rootY = height + 4;
      // Each frond lags its neighbour so the breeze sweeps across.
      const lag = (f / fronds) * Math.PI;
      const bend = Math.sin(phase + lag) * 0.5;
      const color = palette[f % palette.length];

      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, 3 * Math.min(2, granularity));
      ctx.beginPath();
      ctx.moveTo(rootX, rootY);

      let px = rootX;
      let py = rootY;
      for (let s = 1; s <= leaflets + 4; s++) {
        if (s > leaflets) break;
        const t = s / leaflets;
        // Curvature accumulates toward the tip — the bend is strongest at the top.
        const angle = -Math.PI / 2 + bend * t * t;
        px = rootX + Math.cos(angle) * frondLen * t + bend * 8 * t;
        py = rootY + Math.sin(angle) * frondLen * t;
        ctx.lineTo(px, py);
      }
      ctx.stroke();

      // Leaflets — short strokes branching from the rachis sample points.
      ctx.lineWidth = Math.max(1, 1.5 * Math.min(2, granularity));
      for (let s = 1; s <= leaflets; s++) {
        const t = s / leaflets;
        const angle = -Math.PI / 2 + bend * t * t;
        const ax = rootX + Math.cos(angle) * frondLen * t + bend * 8 * t;
        const ay = rootY + Math.sin(angle) * frondLen * t;
        const leafLen = frondLen * 0.18 * (1 - t * 0.6);
        const spread = 0.7 + bend * 0.3;
        ctx.strokeStyle = palette[(f + 1) % palette.length];
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax + Math.cos(angle - spread) * leafLen, ay + Math.sin(angle - spread) * leafLen);
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax + Math.cos(angle + spread) * leafLen, ay + Math.sin(angle + spread) * leafLen);
        ctx.stroke();
      }
    }
  },
};
