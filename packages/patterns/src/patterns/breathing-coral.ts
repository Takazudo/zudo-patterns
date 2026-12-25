import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Polyp Density',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'tentacles',
    label: 'Tentacles per Polyp',
    min: 6,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'breathCycles',
    label: 'Breath Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * breathing-coral — a packed field of coral polyps, each a ring of curved
 * tentacles around a mouth. The tentacles flex outward and draw back in, so the
 * whole colony appears to breathe and feed. Polyps sit on a deterministic
 * lattice (structural rand only).
 *
 * Motion: each polyp's tentacle reach = base·(1 + 0.4·sin(phase + perPolyp))
 * where the per-polyp offset comes from its lattice index, so the breathing
 * ripples across the colony rather than pulsing in unison. Seamless at t=4s.
 */
// scheme-mode: indexed — each polyp's tentacles take a rotating fgColor
export const breathingCoral: PatternGenerator = {
  name: 'breathing-coral',
  displayName: 'Breathing Coral',
  description: 'A packed colony of coral polyps whose rings of curved tentacles flex outward and draw back to feed, the breathing rippling across the lattice',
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
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const tentacles = Math.round(getParam(options, paramDefs, 'tentacles'));
    const breathCycles = Math.round(getParam(options, paramDefs, 'breathCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, breathCycles);

    // Granularity sizes the polyps — coarser knob = larger, fewer-feeling polyps.
    const cell = (width / density) * Math.min(1.5, granularity);
    const colsN = Math.max(1, Math.ceil(width / cell) + 1);
    const rowsN = Math.max(1, Math.ceil(height / cell) + 1);
    const base = cell * 0.32;

    ctx.lineCap = 'round';

    let idx = 0;
    for (let r = -1; r < rowsN + 4; r++) {
      if (r >= rowsN) break;
      for (let c = -1; c < colsN + 4; c++) {
        if (c >= colsN) break;
        // Hex-ish offset rows for a natural pack.
        const cx = c * cell + ((r & 1) ? cell * 0.5 : 0);
        const cy = r * cell;
        const local = phase + (c * 0.6 + r * 0.9);
        const reach = base * (1 + 0.45 * Math.sin(local));
        const color = palette[idx % palette.length];

        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, 1.8 * Math.min(2, granularity));
        for (let t = 0; t < tentacles; t++) {
          const a = (t / tentacles) * Math.PI * 2;
          // Curl the tentacle by bending the control point sideways.
          const curl = 0.4 * Math.cos(local);
          const midX = cx + Math.cos(a + curl) * reach * 0.6;
          const midY = cy + Math.sin(a + curl) * reach * 0.6;
          const endX = cx + Math.cos(a) * reach;
          const endY = cy + Math.sin(a) * reach;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.quadraticCurveTo(midX, midY, endX, endY);
          ctx.stroke();
        }

        // Mouth — a small disc that contracts as the polyp opens.
        ctx.fillStyle = palette[(idx + 2) % palette.length];
        ctx.beginPath();
        ctx.arc(cx, cy, base * 0.3 * (1.2 - 0.4 * Math.sin(local)), 0, Math.PI * 2);
        ctx.fill();
        idx++;
      }
    }
  },
};
