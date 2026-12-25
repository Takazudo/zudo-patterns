import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Tile Size', min: 16, max: 80, step: 1, defaultValue: 40 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Elongated triangular tiling (3.3.3.4.4) — horizontal rows of squares
 * alternating with strips of up/down triangles. Each triangle strip is offset by
 * half a cell from the one two rows below, giving the structure its name.
 */
// scheme-mode: semantic — bg fill + square rows + triangle strips colored from fg pool
export const elongatedTriangular: PatternGenerator = {
  name: 'elongated-triangular',
  displayName: 'Elongated Triangular',
  description: 'Horizontal rows of squares alternate with zigzag strips of up-and-down triangles, each strip nudged sideways for a woven brickwork look',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // s = unit edge length (square side & triangle base).
    const s = Math.max(8, cellSize) / granularity;
    const triH = (Math.sqrt(3) / 2) * s;
    // One band period = one square row (height s) + one triangle row (height triH).
    const bandH = s + triH;

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    const sqColor = fgColors[colorOffset % fgColors.length];
    const triUp = fgColors[(colorOffset + 1) % fgColors.length];
    const triDn = fgColors[(colorOffset + 2) % fgColors.length];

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

    // Anchor about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // X-pitch is the unit edge s; Y-pitch is the full band period bandH (square row +
    // triangle strip). Per-axis call. The per-band half-cell X interlace offset is
    // preserved on top of the centered X origin (never doubled). At granularity=1 they vanish.
    const { ox } = centeredGridOrigin(width, height, s);
    const { oy } = centeredGridOrigin(width, height, bandH);

    const cols = Math.ceil(width / s) + 4;
    const bands = Math.ceil(height / bandH) + 4;

    for (let b = -2; b < bands; b++) {
      const bandTop = b * bandH + oy;
      if (bandTop > height + bandH || bandTop < -bandH * 2) continue;

      // Square row.
      const sqTop = bandTop;
      const sqBot = bandTop + s;
      // Triangle strip row.
      const triTop = sqBot;
      const triBot = sqBot + triH;

      // Half-offset alternates per band so triangle apexes interlock.
      const off = b % 2 === 0 ? 0 : s / 2;

      for (let col = -2; col < cols; col++) {
        const x = col * s + off + ox;
        if (x < -s || x > width + s) continue;

        // Consume rand() unconditionally.
        const _u = rand();
        void _u;

        // Square.
        poly(
          [
            [x, sqTop],
            [x + s, sqTop],
            [x + s, sqBot],
            [x, sqBot],
          ],
          sqColor,
        );

        // Up triangle (apex up at top of strip).
        poly(
          [
            [x, triBot],
            [x + s, triBot],
            [x + s / 2, triTop],
          ],
          triUp,
        );
        // Down triangle (apex down at bottom of strip), shifted by half.
        poly(
          [
            [x + s / 2, triTop],
            [x + s + s / 2, triTop],
            [x + s, triBot],
          ],
          triDn,
        );
      }
    }
  },
};
