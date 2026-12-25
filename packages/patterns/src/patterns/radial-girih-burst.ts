import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // Number of concentric girih rings radiating from center.
    key: 'rings',
    label: 'Rings',
    type: 'slider',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
  {
    // Angular spokes — number of girih wedges per ring.
    key: 'spokes',
    label: 'Spokes',
    type: 'slider',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    // Outline strap thickness as fraction of ring spacing.
    key: 'strapWidth',
    label: 'Strap Width',
    type: 'slider',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    // Color-band rotation per ring (how fast the palette cycles outward).
    key: 'bandStep',
    label: 'Band Step',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
    advanced: true,
  },
];

/**
 * Radial Girih Burst — a girih strapwork medallion radiating from the canvas
 * center: concentric rings subdivided into angular cells whose corners are
 * connected to form a sunburst of interlocked polygons. Already center-rooted, so
 * granularity scales the ring spacing about the middle. STATIC.
 */
// scheme-mode: semantic — bg + radiating ring colors from fg pool
export const radialGirihBurst: PatternGenerator = {
  name: 'radial-girih-burst',
  displayName: 'Radial Girih Burst',
  description: 'Concentric girih strapwork medallion radiating polygon cells from the center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rings = Math.max(2, Math.round(getParam(options, paramDefs, 'rings')));
    const granularity = getParam(options, paramDefs, 'granularity');
    const spokes = Math.max(3, Math.round(getParam(options, paramDefs, 'spokes')));
    const strapWidth = getParam(options, paramDefs, 'strapWidth');
    const bandStep = Math.max(1, Math.round(getParam(options, paramDefs, 'bandStep')));

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + 4;
    // Granularity scales ring spacing about the center (already radial).
    const ringStep = (maxR / rings) / granularity;

    // Per-seed starting color offset.
    const startPick = Math.floor(rand() * fgColors.length);

    const ringCount = Math.ceil(maxR / ringStep) + 1;

    for (let ring = 0; ring < ringCount; ring++) {
      const rOuter = (ring + 1) * ringStep;
      const rInner = ring * ringStep;
      // Twist alternate rings for the interlocked girih look.
      const twist = (ring % 2 === 0 ? 0 : Math.PI / spokes);
      const color = fgColors[(startPick + ring * bandStep) % fgColors.length];

      for (let s = 0; s < spokes; s++) {
        const a0 = (Math.PI * 2 * s) / spokes + twist;
        const a1 = (Math.PI * 2 * (s + 1)) / spokes + twist;
        const am = (a0 + a1) / 2;
        // Consume rand() unconditionally per wedge for stable PRNG; jitter the
        // outer apex radius slightly for an organic hand-cut girih feel.
        const jig = 1 + (rand() - 0.5) * 0.06;
        const rApex = rOuter * jig;

        // Kite-shaped girih cell spanning the ring band.
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a0) * rInner, cy + Math.sin(a0) * rInner);
        ctx.lineTo(cx + Math.cos(am) * rOuter, cy + Math.sin(am) * rOuter);
        ctx.lineTo(cx + Math.cos(a1) * rInner, cy + Math.sin(a1) * rInner);
        ctx.lineTo(cx + Math.cos(am) * rInner * 0.6, cy + Math.sin(am) * rInner * 0.6);
        ctx.closePath();
        ctx.fillStyle = s % 2 === 0 ? color : fgColors[(startPick + ring * bandStep + 2) % fgColors.length];
        ctx.fill();
        ctx.strokeStyle = withAlpha(darken(color, 0.4), 0.55);
        ctx.lineWidth = Math.max(0.6, ringStep * strapWidth);
        ctx.stroke();
      }
    }
  },
};
