import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals Per Ring',
    min: 6,
    max: 14,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * rosette-petal-rotate — a single large central rosette built from concentric
 * petal rings that counter-rotate: even rings turn clockwise, odd rings turn the
 * other way, so the rosette appears to twist open and shut.
 *
 * Motion: ring k's angular offset = ±loopPhase, integer turns per loop, so the
 * interleaving repeats exactly at t=4s.
 */
// scheme-mode: indexed — each concentric petal ring takes a successive fgColor
export const rosettePetalRotate: PatternGenerator = {
  name: 'rosette-petal-rotate',
  displayName: 'Rosette Petal Rotate',
  description: 'A central Islamic rosette of concentric petal rings that counter-rotate ring by ring, twisting the bloom open and shut against itself',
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
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.min(width, height) * 0.5;
    const rings = Math.max(3, Math.floor(6 * granularity));

    ctx.lineJoin = 'round';

    for (let ring = rings; ring >= 1; ring--) {
      const rr = (ring / rings) * maxR;
      const petalR = rr * 0.55;
      const dir = ring % 2 === 0 ? 1 : -1;
      const offset = phase * dir;
      ctx.fillStyle = palette[ring % palette.length];
      for (let p = 0; p < petals; p++) {
        const a = offset + (p / petals) * Math.PI * 2;
        // one elongated "lead" petal per ring marks the ring's orientation, so
        // any rotation (even a half-turn on an even petal count) moves the lead
        // to a new slot and the frame is never self-mapped.
        const lead = p === 0 ? 1.35 : 1;
        const reach = rr * lead;
        // asymmetric teardrop petal: narrow tip at the outer rim, rounded base
        // near the hub — orientation `a` vs `a+π` stays visibly distinct.
        const tipX = cx + Math.cos(a) * reach;
        const tipY = cy + Math.sin(a) * reach;
        const baseX = cx + Math.cos(a) * (reach - petalR * 1.4);
        const baseY = cy + Math.sin(a) * (reach - petalR * 1.4);
        const nx = Math.cos(a + Math.PI / 2);
        const ny = Math.sin(a + Math.PI / 2);
        const w = petalR * 0.4;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.quadraticCurveTo(baseX + nx * w, baseY + ny * w, baseX, baseY);
        ctx.quadraticCurveTo(baseX - nx * w, baseY - ny * w, tipX, tipY);
        ctx.closePath();
        ctx.fill();
      }
    }

    // still center hub
    ctx.fillStyle = palette[0];
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * 0.08, 0, Math.PI * 2);
    ctx.fill();
  },
};
