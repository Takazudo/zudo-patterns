import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'knots',
    label: 'Trefoil Grid',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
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
 * trefoil-knot-orbit-spin — a grid of overhand trefoil knots, each drawn as a
 * three-lobed parametric knot curve that rotates about its own center; a glint
 * orbits around each knot's strand to read the over-under crossings.
 *
 * Motion: each trefoil rotates by an integer number of full turns over the 4s
 * loop (seamless). A phase offset places the still frame mid-spin.
 */
// scheme-mode: indexed — each trefoil lobe pass takes a distinct fgColors entry
export const trefoilKnotOrbitSpin: PatternGenerator = {
  name: 'trefoil-knot-orbit-spin',
  displayName: 'Trefoil Knot Orbit Spin',
  description: 'A grid of three-lobed trefoil knots, each turning about its center while a glint orbits its strand to trace the over-and-under crossings',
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
    const knots = Math.round(getParam(options, paramDefs, 'knots'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Phase offset places the still frame mid-spin.
    const phase = loopPhase(options.timeSec, 4, spinCycles) + Math.PI * 0.5;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const n = Math.max(1, knots);
    const cellW = width / n;
    const cellH = height / n;
    const scale = Math.min(cellW, cellH) * 0.2;
    const samples = Math.max(120, Math.floor(220 * granularity));

    ctx.lineCap = 'round';
    ctx.lineWidth = scale * 0.5;

    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        const rot = phase + (gx + gy) * 0.4;
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        const base = palette[(gx + gy) % palette.length];
        ctx.strokeStyle = base;
        ctx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const t = (i / samples) * Math.PI * 2;
          // Parametric trefoil knot projection.
          const px = Math.sin(t) + 2 * Math.sin(2 * t);
          const py = Math.cos(t) - 2 * Math.cos(2 * t);
          const x = cx + (px * cos - py * sin) * scale;
          const y = cy + (px * sin + py * cos) * scale;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Orbiting glint along the strand.
        const gt = ((phase / (Math.PI * 2)) % 1) * Math.PI * 2;
        const segs = Math.max(16, Math.floor(28 * granularity));
        ctx.lineWidth = scale * 0.6;
        for (let i = 0; i < segs; i++) {
          const t = gt + (i / segs) * 0.6;
          const px = Math.sin(t) + 2 * Math.sin(2 * t);
          const py = Math.cos(t) - 2 * Math.cos(2 * t);
          const x = cx + (px * cos - py * sin) * scale;
          const y = cy + (px * sin + py * cos) * scale;
          const fade = 1 - i / segs;
          ctx.strokeStyle = lerpColor(base, '#ffffff', fade * 0.85);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + 1, y);
          ctx.stroke();
        }
        ctx.lineWidth = scale * 0.5;
      }
    }
  },
};
