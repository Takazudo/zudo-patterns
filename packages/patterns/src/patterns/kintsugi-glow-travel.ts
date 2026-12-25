import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seams',
    label: 'Gold Seams',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'travelCycles',
    label: 'Travel Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * kintsugi-glow-travel — broken-pottery shards joined by gold (kintsugi) seams,
 * with a warm glow pulse that travels along each seam from one end to the other.
 *
 * Motion: a bright travelling node slides along the seam polyline by loop
 * phase, brightening the segment it passes; the wrap returns it to the start so
 * t=0 and t=4s coincide. The shard fills are static stone; only the seams move.
 */
// scheme-mode: indexed — shards take darker fgColors; seams are a fixed warm gold lightened at the travelling node
export const kintsugiGlowTravel: PatternGenerator = {
  name: 'kintsugi-glow-travel',
  displayName: 'Kintsugi Glow Travel',
  description: 'Repaired-pottery shards laced with gold kintsugi seams, a warm glow pulse travelling along each seam from end to end',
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
    const seams = Math.round(getParam(options, paramDefs, 'seams'));
    const travelCycles = Math.round(getParam(options, paramDefs, 'travelCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity sets the number of segments per seam (finer travelling glow).
    const segs = Math.max(6, Math.floor(12 * granularity));
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const gold = '#d9a441';

    // Static shard fill: coarse diagonal bands of darkened palette stone.
    const bands = seams + 4;
    for (let b = 0; b < bands; b++) {
      ctx.fillStyle = lerpColor(palette[b % palette.length], '#000000', 0.35);
      const x0 = (b / bands) * width * 1.4 - height * 0.4;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0 + width / bands, 0);
      ctx.lineTo(x0 + width / bands + height * 0.4, height);
      ctx.lineTo(x0 + height * 0.4, height);
      ctx.closePath();
      ctx.fill();
    }

    const phase = loopPhase(options.timeSec, 4, travelCycles);
    const node = (phase / (Math.PI * 2)) % 1;

    ctx.lineWidth = Math.max(1.5, width * 0.012);
    for (let s = 0; s < seams; s++) {
      // Each seam is a jagged polyline crossing the canvas at a fixed angle.
      const baseY = ((s + 0.5) / seams) * height;
      const amp = height * 0.06;
      for (let i = 0; i < segs; i++) {
        const t0 = i / segs;
        const t1 = (i + 1) / segs;
        const y0 = baseY + Math.sin((t0 + s) * 8) * amp;
        const y1 = baseY + Math.sin((t1 + s) * 8) * amp;
        // Glow strength: distance of segment midpoint from travelling node.
        const mid = (t0 + t1) / 2;
        let d = Math.abs(mid - node);
        if (d > 0.5) d = 1 - d;
        const glow = Math.max(0, 1 - d * 7);
        ctx.strokeStyle = lerpColor(gold, '#fff4d6', glow);
        ctx.beginPath();
        ctx.moveTo(t0 * width, y0);
        ctx.lineTo(t1 * width, y1);
        ctx.stroke();
      }
    }
  },
};
