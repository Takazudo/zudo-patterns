import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Flower Size', min: 24, max: 130, step: 1, defaultValue: 64 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Floret pentagonal tiling — six congruent pentagons pinwheel around a shared
 * center to form a hexagonal "flower", and the flowers tile the plane on a
 * hexagonal lattice. Each pentagon is a wedge of the hexagon with a kinked outer
 * edge, so each flower reads as a six-petal rosette.
 */
// scheme-mode: semantic — bg fill + six pinwheel pentagons colored from fg pool
export const floretPentagonal: PatternGenerator = {
  name: 'floret-pentagonal',
  displayName: 'Floret Pentagonal',
  description: 'Six pentagons pinwheel into hexagonal flowers (floret tiling)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // R = circumradius of the flower's hexagonal footprint.
    const R = Math.max(16, cellSize) / granularity;
    // Hex lattice for flower centers (pointy-top spacing).
    const hexW = Math.sqrt(3) * R;
    const rowStep = R * 1.5;

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    const poly = (pts: [number, number][], color: string): void => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    };

    // Anchor the flower (pointy-top hex) lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (hexW) ≠ Y-pitch (rowStep) → per-axis call. The
    // per-row half-cell X offset is preserved on top of the centered origin (never doubled),
    // keeping the floret tiling seamless. At granularity=1 the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, hexW);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    for (let row = -2; row < rows; row++) {
      const offsetX = row % 2 === 0 ? 0 : hexW / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * hexW + offsetX + ox;
        const cy = row * rowStep + oy;
        if (cx < -R * 2 || cx > width + R * 2 || cy < -R * 2 || cy > height + R * 2) continue;

        // Consume rand() unconditionally.
        const _u = rand();
        void _u;

        // Six pentagon petals pinwheel by 60° around the center.
        for (let k = 0; k < 6; k++) {
          const a0 = (Math.PI / 3) * k - Math.PI / 2;
          const a1 = a0 + Math.PI / 3;
          // Outer hex corner directions at the start/end of this wedge.
          const o0x = cx + Math.cos(a0) * R;
          const o0y = cy + Math.sin(a0) * R;
          const o1x = cx + Math.cos(a1) * R;
          const o1y = cy + Math.sin(a1) * R;
          // Kink point: pushed out beyond the edge midpoint to give the petal its
          // pentagon shape and pinwheel twist.
          const am = a0 + Math.PI / 6;
          const kx = cx + Math.cos(am) * R * 1.12;
          const ky = cy + Math.sin(am) * R * 1.12;
          // Inner pivot offset from center (the pinwheel hub), rotated for chirality.
          const ipx = cx + Math.cos(a0 + Math.PI / 9) * R * 0.34;
          const ipy = cy + Math.sin(a0 + Math.PI / 9) * R * 0.34;

          const color = fgColors[(colorOffset + k) % fgColors.length];
          poly([[cx, cy], [ipx, ipy], [o0x, o0y], [kx, ky], [o1x, o1y]], color);
        }
      }
    }
  },
};
