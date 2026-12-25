import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Knot Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    // Number of strapwork arms spun around each knot node (pinwheel blades).
    type: 'slider',
    key: 'arms',
    label: 'Strap Arms',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    // Pinwheel skew: how far each arm is rotated off the radial, giving the
    // characteristic spinning girih twist.
    type: 'slider',
    key: 'twist',
    label: 'Pinwheel Twist',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.28,
  },
  {
    // Strap band width as a fraction of the knot radius.
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * Pinwheel Girih Knot — at each grid node a set of girih strapwork arms spins
 * outward in a pinwheel (rotating-square) arrangement, each arm a tapered band
 * that interlaces over-and-under with its neighbours to form a woven knot.
 * The deliberate off-radial twist produces the dynamic spinning geometry seen
 * in Seljuk and Timurid corner-knot panels — distinct from the static radial
 * symmetry of star rosettes. Bands carry a darkened under-shadow at each
 * crossing to read the interlace depth.
 */
// scheme-mode: semantic — bg + woven strap colors from fg pool
export const pinwheelGirihKnot: PatternGenerator = {
  name: 'pinwheel-girih-knot',
  displayName: 'Pinwheel Girih Knot',
  description:
    'Spinning pinwheel of girih strapwork arms interlacing into woven corner knots with over-under shadowed crossings, echoing dynamic Seljuk and Timurid knotwork panels.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const arms = Math.max(3, Math.round(getParam(options, paramDefs, 'arms')));
    const twist = getParam(options, paramDefs, 'twist');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const knotR = cell * 0.62;
    const half = cell * 0.5;

    // Draw one tapered strap arm as a quad with a darkened under-shadow first.
    const drawArm = (
      cx: number,
      cy: number,
      angle: number,
      color: string,
    ): void => {
      const tw = cell * bandWidth;
      // Off-radial direction (twist) and its perpendicular.
      const dirA = angle + twist;
      const dx = Math.cos(dirA);
      const dy = Math.sin(dirA);
      const px = -dy;
      const py = dx;
      const innerR = cell * 0.1;

      const x1a = cx + dx * innerR + px * tw;
      const y1a = cy + dy * innerR + py * tw;
      const x1b = cx + dx * innerR - px * tw;
      const y1b = cy + dy * innerR - py * tw;
      // Taper the band toward the rim.
      const x2a = cx + dx * knotR + px * tw * 0.4;
      const y2a = cy + dy * knotR + py * tw * 0.4;
      const x2b = cx + dx * knotR - px * tw * 0.4;
      const y2b = cy + dy * knotR - py * tw * 0.4;

      // Under-shadow offset (interlace depth cue).
      ctx.beginPath();
      ctx.moveTo(x1a + px * 0.0, y1a + 1.2);
      ctx.lineTo(x1b, y1b + 1.2);
      ctx.lineTo(x2b, y2b + 1.2);
      ctx.lineTo(x2a, y2a + 1.2);
      ctx.closePath();
      ctx.fillStyle = darken(color, 0.35);
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(x1a, y1a);
      ctx.lineTo(x1b, y1b);
      ctx.lineTo(x2b, y2b);
      ctx.lineTo(x2a, y2a);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + half;
        const cy = row * cell + oy + half;

        if (
          cx < -knotR ||
          cx > width + knotR ||
          cy < -knotR ||
          cy > height + knotR
        )
          continue;

        // Seed per-node start angle + color pick — consume rand() unconditionally.
        const startA = rand() * Math.PI * 2;
        const pick = Math.floor(rand() * fgColors.length);
        const armColor = fgColors[pick % fgColors.length];
        const altColor = fgColors[(pick + 3) % fgColors.length];

        for (let a = 0; a < arms; a++) {
          const angle = startA + (a / arms) * Math.PI * 2;
          // Alternate the two strap colors to read the over-under weave.
          drawArm(cx, cy, angle, a % 2 === 0 ? armColor : altColor);
        }

        // Central knot eye.
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.1, 0, Math.PI * 2);
        ctx.fillStyle = fgColors[(pick + 5) % fgColors.length];
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.05, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(darken(armColor, 0.4), 0.9);
        ctx.fill();
      }
    }
  },
};
