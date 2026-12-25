import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rings',
    label: 'Petal Rings',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals Per Ring',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'bloomCycles',
    label: 'Bloom Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * mandala-bloom-spin — concentric rings of mandala petals that BLOOM outward
 * (radial scale swelling and shrinking) while each ring counter-rotates against
 * its neighbours, so the whole mandala breathes open and closed as it slowly
 * turns.
 *
 * Motion: petal radius is modulated by (1−cos)/2 of loopPhase (a 0→1→0 bloom),
 * and ring rotation is a fraction of a full turn over the loop — both return to
 * start at t=durationSec (seamless). Distinct from mandala-spin-rings (pure
 * spin) and rangoli-bloom — here rings simultaneously BLOOM and counter-spin.
 */
// scheme-mode: indexed — each petal ring takes a color from fgColors
export const mandalaBloomSpin: PatternGenerator = {
  name: 'mandala-bloom-spin',
  displayName: 'Mandala Bloom Spin',
  description: 'Concentric petal rings that swell open and shrink closed while counter-rotating, a mandala breathing in and out as it slowly turns',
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
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const bloomCycles = Math.round(getParam(options, paramDefs, 'bloomCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ringCount = Math.max(1, Math.round(rings * granularity));
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;

    // Phase offset by 0.5 cycle so t=0 sits mid-bloom (avoids half-loop symmetry).
    const phase = loopPhase(options.timeSec, 4, bloomCycles) + Math.PI / 2;
    // Bloom factor 0 → 1 → 0; spin advances linearly with the raw phase.
    const bloom = 0.55 + 0.45 * (1 - Math.cos(phase)) / 2;
    const spin = loopPhase(options.timeSec, 4, bloomCycles);

    function drawPetal(r: number, ang: number, size: number, color: string): void {
      const px = cx + Math.cos(ang) * r;
      const py = cy + Math.sin(ang) * r;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.beginPath();
      // Lens/leaf petal pointing outward.
      ctx.moveTo(-size * 0.5, 0);
      ctx.quadraticCurveTo(0, -size * 0.45, size * 0.7, 0);
      ctx.quadraticCurveTo(0, size * 0.45, -size * 0.5, 0);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
    }

    for (let ring = 0; ring < ringCount; ring++) {
      const ringFrac = (ring + 1) / (ringCount + 1);
      const baseR = ringFrac * maxR * 0.85 * bloom;
      const color = palette[ring % palette.length];
      const dir = ring % 2 === 0 ? 1 : -1;
      const rot = spin * dir * (0.5 + ring * 0.2);
      const petalSize = (maxR / (ringCount + 1)) * (0.9 - ringFrac * 0.3);
      for (let p = 0; p < petals; p++) {
        const ang = (p / petals) * Math.PI * 2 + rot;
        const alpha = 0.55 + 0.4 * bloom;
        drawPetal(baseR, ang, petalSize, withAlpha(color, alpha));
      }
    }

    // Center bindu that pulses with the bloom.
    ctx.fillStyle = withAlpha(palette[ringCount % palette.length], 0.9);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2, maxR * 0.05 * bloom), 0, Math.PI * 2);
    ctx.fill();
  },
};
