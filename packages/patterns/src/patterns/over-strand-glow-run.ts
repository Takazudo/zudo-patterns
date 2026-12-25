import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'strands',
    label: 'Braid Strands',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'runCycles',
    label: 'Glow Run Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * over-strand-glow-run — a flat three-plus-strand braid drawn as interleaved
 * sine ribbons; a single bright glow packet travels along whichever strand is
 * currently the OVER strand at each crossing, hopping from ribbon to ribbon as
 * the weave dictates.
 *
 * Motion: the glow's position advances by an integer number of full laps over
 * the 4s loop, so t=0 and t=4s coincide (seamless). A half-cycle phase offset
 * puts t=0 mid-run rather than at the start marker.
 */
// scheme-mode: indexed — each braid strand takes a distinct fgColors entry
export const overStrandGlowRun: PatternGenerator = {
  name: 'over-strand-glow-run',
  displayName: 'Over-Strand Glow Run',
  description: 'A flat woven braid where a single packet of light races forward along whichever strand currently passes over the top',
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
    const strands = Math.round(getParam(options, paramDefs, 'strands'));
    const runCycles = Math.round(getParam(options, paramDefs, 'runCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Half-cycle offset so the still frame lands mid-run, not at the seam.
    const phase = loopPhase(options.timeSec, 4, runCycles) + Math.PI;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const bandHeight = height / strands;
    const samples = Math.max(60, Math.floor(120 * granularity));
    const amp = bandHeight * 0.42;

    ctx.lineCap = 'round';
    ctx.lineWidth = bandHeight * 0.5;

    // Draw each strand as a travelling sine ribbon down its lane.
    for (let s = 0; s < strands; s++) {
      const yMid = (s + 0.5) * bandHeight;
      const base = palette[s % palette.length];
      const lanePhase = (s / strands) * Math.PI * 2;
      ctx.strokeStyle = base;
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const x = (i / samples) * width;
        const y = yMid + Math.sin((i / samples) * Math.PI * 2 * 3 + lanePhase) * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Glow packet: rides along x; its lane index is chosen by the weave so it
    // sits on the strand crossing over the top at that x.
    const glowX = (((phase / (Math.PI * 2 * runCycles)) % 1) + 1) % 1;
    const headX = glowX * width;
    const tail = width * 0.18;
    const glowSamples = Math.max(24, Math.floor(48 * granularity));
    ctx.lineWidth = bandHeight * 0.55;
    for (let i = 0; i < glowSamples; i++) {
      const x = headX - (i / glowSamples) * tail;
      if (x < 0 || x > width) continue;
      const u = x / width;
      // Over strand = the strand whose sine is highest (closest to top) here.
      let overLane = 0;
      let best = Infinity;
      for (let s = 0; s < strands; s++) {
        const lanePhase = (s / strands) * Math.PI * 2;
        const y = (s + 0.5) * bandHeight + Math.sin(u * Math.PI * 2 * 3 + lanePhase) * amp;
        if (y < best) {
          best = y;
          overLane = s;
        }
      }
      const lanePhase = (overLane / strands) * Math.PI * 2;
      const y = (overLane + 0.5) * bandHeight + Math.sin(u * Math.PI * 2 * 3 + lanePhase) * amp;
      const fade = 1 - i / glowSamples;
      ctx.strokeStyle = lerpColor(palette[overLane % palette.length], '#ffffff', fade * 0.9);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 1, y);
      ctx.stroke();
    }
  },
};
