import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  paletteAt,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'occluderScale',
    label: 'Occluder Scale',
    min: 0.45,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'shadowOffset',
    label: 'Shadow Offset',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'softness',
    label: 'Penumbra Softness',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'latticeSkew',
    label: 'Lattice Skew',
    min: -0.35,
    max: 0.35,
    step: 0.05,
    defaultValue: 0.2,
  },
  granularityParam({ label: 'Lattice Granularity' }),
];

interface LatticePoint {
  x: number;
  y: number;
}

function latticePoints(
  width: number,
  height: number,
  cell: number,
  skew: number,
): LatticePoint[] {
  const { ox, oy } = centeredGridOrigin(width, height, cell);
  // A row's skew can translate it by abs(skew)*height. Expand the column
  // visit range by that exact number of cells so high-granularity rows still
  // cover both canvas edges instead of exposing a triangular background gap.
  const skewColumns = Math.ceil((Math.abs(skew) * height) / cell);
  const margin = 4 + skewColumns;
  const columns = Math.ceil(width / cell) + margin * 2;
  const rows = Math.ceil(height / cell) + 8;
  const points: LatticePoint[] = [];
  for (let row = -4; row < rows - 4; row++) {
    const y = row * cell + oy;
    const rowShift = row * cell * skew;
    for (let column = -margin; column < columns - margin; column++) {
      const x = column * cell + ox + rowShift;
      if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
      points.push({ x, y });
    }
  }
  return points;
}

/**
 * Chromatic Penumbra Lattice — repeated solid occluders under three colored
 * area lights. Each light owns a different offset vector and a radial falloff;
 * painting complete shadow layers before the opaque occluders lets two- and
 * three-shadow intersections form real composited overlap colors. The center
 * disks remain aligned, so the effect reads as illumination rather than three
 * decoratively displaced copies of the motif.
 */
// scheme-mode: indexed — bg, three fixed shadow slots, and a fixed occluder slot
export const chromaticPenumbraLattice: PatternGenerator = {
  name: 'chromatic-penumbra-lattice',
  schemeMode: 'indexed',
  displayName: 'Chromatic Penumbra Lattice',
  description:
    'A skewed lattice of opaque disks casts three soft palette shadows whose intersections form distinct overlap zones',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const occluderScale = getParam(options, paramDefs, 'occluderScale');
    const shadowOffset = getParam(options, paramDefs, 'shadowOffset');
    const softness = getParam(options, paramDefs, 'softness');
    const latticeSkew = getParam(options, paramDefs, 'latticeSkew');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;

    const bg = paletteAt(colorScheme, 0);
    const anchor = paletteAt(colorScheme, 1);
    // Direct indexed slots remain authoritative. The small anchor admixture
    // keeps all three lights visible when a minimal two-color scheme wraps one
    // of those slots back to the background.
    const shadowColors = [1, 2, 3].map((slot, index) =>
      lerpColor(paletteAt(colorScheme, slot), anchor, index * 0.1),
    );
    const occluder = lerpColor(bg, paletteAt(colorScheme, 4), 0.3);
    const rim = lerpColor(lighten(occluder, 0.35), anchor, 0.25);

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const shortEdge = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const cell = shortEdge / (5.4 * granularity);
    const radius = Math.max(1, cell * 0.43 * occluderScale);
    const blurReach = radius + cell * (0.08 + softness * 0.24);
    const points = latticePoints(logicalWidth, logicalHeight, cell, latticeSkew);
    const lightAngles = [-35, 92, 218].map((degrees) => (degrees * Math.PI) / 180);

    // Keep every path and gradient in the direct render's logical coordinate
    // space. The integer crop translation then happens once in the canvas CTM,
    // avoiding device-space rounding drift from adding a large origin to each
    // radial-gradient landmark independently.
    ctx.save();
    ctx.translate(offsetX, offsetY);

    // One complete layer per light makes intersections meaningful: source-over
    // composition accumulates the actual penumbrae before any occluder covers
    // their shared center.
    for (let light = 0; light < lightAngles.length; light++) {
      const angle = lightAngles[light];
      const dx = Math.cos(angle) * cell * shadowOffset;
      const dy = Math.sin(angle) * cell * shadowOffset;
      const color = shadowColors[light];
      for (const point of points) {
        const cx = point.x + dx;
        const cy = point.y + dy;
        const gradient = ctx.createRadialGradient(
          cx,
          cy,
          radius * (0.42 + (1 - softness) * 0.25),
          cx,
          cy,
          blurReach,
        );
        gradient.addColorStop(0, withAlpha(color, 0.58));
        gradient.addColorStop(Math.max(0.2, 0.72 - softness * 0.35), withAlpha(color, 0.42));
        gradient.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(cx, cy, blurReach, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Opaque, perfectly registered blockers are painted last. Their subtle rim
    // establishes the casting plane without introducing a masonry/drop-shadow
    // reading like the breeze-block comparator.
    ctx.fillStyle = occluder;
    ctx.strokeStyle = withAlpha(rim, 0.72);
    ctx.lineWidth = Math.max(0.65, cell * 0.025);
    for (const point of points) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  },
};
