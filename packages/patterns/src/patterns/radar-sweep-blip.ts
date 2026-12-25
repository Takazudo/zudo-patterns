import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Range Rings',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'blips',
    label: 'Contacts',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
];

/**
 * radar-sweep-blip — a radar scope: faint concentric range rings with a single
 * bright wedge sweeping around the center, lighting up scattered "contact" blips
 * as the beam passes over them.
 *
 * Motion: the sweep wedge rotates one full turn over the 4s loop (seamless), and
 * each blip's brightness tracks angular proximity to the beam.
 */
// scheme-mode: semantic — bg scope + sweep/blips from fg pool
export const radarSweepBlip: PatternGenerator = {
  name: 'radar-sweep-blip',
  displayName: 'Radar Sweep Blip',
  description: 'A radar scope with faint range rings and a bright wedge sweeping around the center, flashing scattered contact blips as it passes',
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
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const blips = Math.round(getParam(options, paramDefs, 'blips'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : ['#888888'];
    const ringColor = palette[0];
    const sweepColor = palette[1 % palette.length];
    const blipColor = palette[2 % palette.length];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = (Math.min(width, height) / 2) * 0.95;

    // Offset the start angle by 0.3 of a turn so t=0 lands mid-sweep, not at a seam.
    const beam = loopPhase(options.timeSec, 4, 1) + Math.PI * 0.6;

    // Faint range rings.
    const ringCount = Math.max(2, Math.round(rings * granularity));
    ctx.lineWidth = Math.max(1, maxR * 0.006);
    for (let i = 1; i <= ringCount; i++) {
      const r = (maxR * i) / ringCount;
      ctx.strokeStyle = withAlpha(ringColor, 0.22);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // The sweep wedge — a soft fading trail behind the leading edge.
    const trailSegs = 32;
    const trailSpan = Math.PI * 0.55;
    for (let s = 0; s < trailSegs; s++) {
      const f = s / trailSegs;
      const a0 = beam - f * trailSpan;
      const a1 = beam - ((s + 1) / trailSegs) * trailSpan;
      ctx.fillStyle = withAlpha(sweepColor, 0.5 * (1 - f));
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, maxR, a1, a0 + 0.01);
      ctx.closePath();
      ctx.fill();
    }

    // Scattered contacts — flash when the beam is near their angle.
    for (let i = 0; i < blips; i++) {
      const ba = rand() * Math.PI * 2;
      const br = maxR * (0.18 + rand() * 0.78);
      const bx = cx + Math.cos(ba) * br;
      const by = cy + Math.sin(ba) * br;
      // Angular distance from the beam (wrapped to [0, π]).
      let d = Math.abs(((beam - ba + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      const glow = Math.max(0, 1 - d / 0.9);
      const dotR = maxR * 0.012 * (1 + glow * 2.5);
      ctx.fillStyle = withAlpha(blipColor, 0.25 + glow * 0.7);
      ctx.beginPath();
      ctx.arc(bx, by, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
