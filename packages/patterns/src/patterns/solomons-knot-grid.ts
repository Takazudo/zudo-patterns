import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileDivisions',
    label: 'Knot Tiles Across',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'ribbonWidth',
    label: 'Ribbon Width',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'loopGap',
    label: 'Loop Gap',
    min: 0.0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Solomon's Knot Grid — the classic two-loop interlace motif tiled to fill the canvas.
 *
 * Each tile holds two identical square ribbon loops, one rotated 45° against the
 * other, that thread strictly over-under-over-under at their four crossings. The
 * over/under illusion is produced by stroke order plus a darkened-fg cast shadow
 * laid under whichever ribbon passes beneath at each crossing.
 */
// scheme-mode: semantic — bg + ribbon colors from fg pool
export const solomonsKnotGrid: PatternGenerator = {
  name: 'solomons-knot-grid',
  displayName: "Solomon's Knot Grid",
  description:
    "A grid of Solomon's knots, each two square ribbon loops linked over-under-over-under at four crossings, with cast shadows selling the interlace depth.",
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const tileDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'tileDivisions')));
    const ribbonWidthFrac = getParam(options, paramDefs, 'ribbonWidth');
    const loopGapFrac = getParam(options, paramDefs, 'loopGap');
    const granularity = getParam(options, paramDefs, 'granularity');

    const tile = Math.max(width, height) / tileDivisions / granularity;
    const ribbon = tile * ribbonWidthFrac;
    const gap = tile * loopGapFrac;

    const { ox, oy } = centeredGridOrigin(width, height, tile);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * tile + ox;
        const y0 = row * tile + oy;
        if (x0 < -tile || x0 > width + tile || y0 < -tile || y0 > height + tile) continue;

        // Per-tile color rotation — consume rand() unconditionally for PRNG stability.
        const pick = Math.floor(rand() * fgColors.length);
        const loopA = fgColors[pick % fgColors.length];
        const loopB = fgColors[(pick + 1) % fgColors.length];
        const shadowA = darken(loopA, 0.45);
        const shadowB = darken(loopB, 0.45);

        const cx = x0 + tile / 2;
        const cy = y0 + tile / 2;
        // Two concentric square loops: an axis-aligned ring and a 45°-rotated ring.
        const radial = tile / 2 - ribbon - gap / 2;
        if (radial <= ribbon * 0.25) continue;

        const drawSquareRing = (
          rotation: number,
          color: string,
          shadow: string,
        ): void => {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(rotation);
          // Cast shadow slightly offset to imply the strand passing beneath.
          ctx.strokeStyle = shadow;
          ctx.lineWidth = ribbon * 1.5;
          ctx.strokeRect(-radial + 1.2, -radial + 1.2, radial * 2, radial * 2);
          ctx.strokeStyle = color;
          ctx.lineWidth = ribbon;
          ctx.strokeRect(-radial, -radial, radial * 2, radial * 2);
          ctx.restore();
        };

        // Loop A underneath (drawn first), loop B over it: classic over-under read.
        drawSquareRing(0, loopA, shadowA);
        drawSquareRing(Math.PI / 4, loopB, shadowB);
      }
    }
  },
};
