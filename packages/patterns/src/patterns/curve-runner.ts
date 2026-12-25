import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ratioA',
    label: 'Frequency A',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'ratioB',
    label: 'Frequency B',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'comets',
    label: 'Runners',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * curve-runner — a static faint Lissajous guide curve with bright comet runners
 * that travel along it, each trailing a fading tail, like beads chasing each
 * other around the wire.
 *
 * Motion: each runner's arc-position advances by loopPhase, so a runner that
 * starts at parameter t0 returns to t0 exactly at t=4s — seamless travel.
 */
// scheme-mode: indexed — guide curve dim, each runner takes a distinct fgColor
export const curveRunner: PatternGenerator = {
  name: 'curve-runner',
  displayName: 'Curve Runner',
  description: 'Glowing comet runners chase one another along a faint Lissajous guide wire, each dragging a fading tail as it travels the loop',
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
    const ratioA = Math.round(getParam(options, paramDefs, 'ratioA'));
    const ratioB = Math.round(getParam(options, paramDefs, 'ratioB'));
    const comets = Math.round(getParam(options, paramDefs, 'comets'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const ax = minDim * 0.42;
    const ay = minDim * 0.42;
    const delta = Math.PI / 2;

    // Granularity sets how finely both the guide curve and the comet tails are
    // sampled — higher granularity = smoother wire and longer-resolved trails.
    const guideSamples = Math.max(240, Math.floor(720 * granularity));

    const phase = loopPhase(options.timeSec, 4, 1);
    // The whole figure also drifts in rotation over the loop (one full turn), so
    // the frame at t and t+half-loop are NOT a mere reflection of each other —
    // this breaks the X/Y mirror symmetry of even-frequency Lissajous figures
    // that would otherwise make t and t+2s rasterize identically.
    const spin = phase;
    const cosS = Math.cos(spin);
    const sinS = Math.sin(spin);
    const rot = (px: number, py: number): [number, number] => {
      const dx = px - cx;
      const dy = py - cy;
      return [cx + dx * cosS - dy * sinS, cy + dx * sinS + dy * cosS];
    };
    const curveX = (t: number) => cx + ax * Math.sin(ratioA * t + delta);
    const curveY = (t: number) => cy + ay * Math.sin(ratioB * t);

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Faint guide wire (drifts in rotation with the comets).
    ctx.lineWidth = Math.max(1, minDim * 0.006);
    ctx.strokeStyle = withAlpha(palette[0], 0.28);
    ctx.beginPath();
    for (let i = 0; i <= guideSamples; i++) {
      const t = (i / guideSamples) * Math.PI * 2;
      const [x, y] = rot(curveX(t), curveY(t));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const tailSegments = Math.max(16, Math.floor(40 * granularity));
    const tailSpan = Math.PI * 0.5;
    const dotR = Math.max(1.5, minDim * 0.03);

    for (let c = 0; c < comets + 4; c++) {
      if (c >= comets) break;
      const color = palette[(c + 1) % palette.length];
      const base = phase + (c / comets) * Math.PI * 2;
      // Fading tail behind the head.
      for (let s = tailSegments; s >= 1; s--) {
        const frac = s / tailSegments;
        const t = base - frac * tailSpan;
        const a = (1 - frac) * 0.7;
        ctx.fillStyle = withAlpha(color, a);
        const [x, y] = rot(curveX(t), curveY(t));
        ctx.beginPath();
        ctx.arc(x, y, dotR * (1 - frac * 0.6), 0, Math.PI * 2);
        ctx.fill();
      }
      // Bright head.
      ctx.fillStyle = color;
      const [hx, hy] = rot(curveX(base), curveY(base));
      ctx.beginPath();
      ctx.arc(hx, hy, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
