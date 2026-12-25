import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petals',
    label: 'Lotus Petals',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'unfurlCycles',
    label: 'Unfurl Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * lotus-unfurl — a central temple lotus whose petals open and close: each petal
 * swings outward from the bud-closed position to fully splayed and back, while a
 * second offset ring of inner petals counter-phases, giving a layered blossom
 * that breathes open like the padma motif in temple ceilings.
 *
 * Motion: petal splay angle and length are loopPhase-driven (cosine), so t=0 is
 * the closed bud and the figure returns to it seamlessly at t=4s.
 */
// scheme-mode: indexed — outer and inner petal rings take distinct fgColors
export const lotusUnfurl: PatternGenerator = {
  name: 'lotus-unfurl',
  displayName: 'Lotus Unfurl',
  description: 'A temple padma whose outer and inner petal rings swing open from a closed bud and counter-phase shut again in a layered blossoming cycle',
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
    const unfurlCycles = Math.round(getParam(options, paramDefs, 'unfurlCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const petalCount = Math.max(4, Math.round(petals * granularity));
    const cx = width / 2;
    const cy = height / 2;
    const maxLen = Math.hypot(width, height) / 2;

    const phase = loopPhase(options.timeSec, 4, unfurlCycles);
    const open = (1 - Math.cos(phase)) / 2; // 0 closed → 1 open → 0 closed

    const drawRing = (n: number, offset: number, lenScale: number, color: string, splay: number) => {
      const len = maxLen * lenScale * (0.25 + 0.75 * splay);
      const halfWidth = (Math.PI / n) * (0.3 + 0.7 * splay);
      ctx.fillStyle = color;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + offset;
        const tipX = cx + Math.cos(a) * len;
        const tipY = cy + Math.sin(a) * len;
        const lx = cx + Math.cos(a - halfWidth) * len * 0.5;
        const ly = cy + Math.sin(a - halfWidth) * len * 0.5;
        const rx = cx + Math.cos(a + halfWidth) * len * 0.5;
        const ry = cy + Math.sin(a + halfWidth) * len * 0.5;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.quadraticCurveTo(lx, ly, tipX, tipY);
        ctx.quadraticCurveTo(rx, ry, cx, cy);
        ctx.closePath();
        ctx.fill();
      }
    };

    // +4 petals on each ring so granularity scale-up keeps the blossom dense.
    drawRing(petalCount + 4, 0, 1, withAlpha(palette[0], 0.85), open);
    drawRing(petalCount + 4, Math.PI / (petalCount + 4), 0.62, withAlpha(palette[1 % palette.length], 0.95), 1 - open);

    ctx.fillStyle = palette[2 % palette.length];
    ctx.beginPath();
    ctx.arc(cx, cy, maxLen * 0.08, 0, Math.PI * 2);
    ctx.fill();
  },
};
