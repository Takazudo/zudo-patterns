import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (A-type): number of rib crossings across the field.
  {
    key: 'weaveCount',
    label: 'Weave Count (Granularity)',
    type: 'slider',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  // Highlight sharpness — exponent of the cross-rib cylinder gradient.
  {
    key: 'highlightSharpness',
    label: 'Highlight Sharpness',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2.3,
  },
  // Curvature depth — peak lighten/darken across each rounded corrugation.
  {
    key: 'curveDepth',
    label: 'Curvature Depth',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Over/under displacement: how far the over-strand rises above the under-strand at a
  // crossing. The offset between the woven strands is the parallax-displacement cue.
  {
    key: 'weaveLift',
    label: 'Over/Under Lift',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  // Shadow cast by the over-strand onto the under-strand at each crossing.
  {
    key: 'contactShadow',
    label: 'Contact Shadow',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.35,
    advanced: true,
  },
];

/**
 * Rounded rib weave — a corrugated basket of horizontal and vertical rounded ribs
 * woven over/under each other. Each rib is shaded with a cylindrical cross-gradient
 * (bright crest along the rib spine, darkening to its rounded sides) so it reads as a
 * tube. At crossings the over-strand is displaced upward and casts a contact shadow on
 * the under-strand, giving a real over/under parallax displacement on top of the
 * curvature shading.
 */
// scheme-mode: semantic — bg + two woven rib colors (cylinder-shaded) from fg pool
export const roundedRibWeave: PatternGenerator = {
  name: 'rounded-rib-weave',
  displayName: 'Rounded Rib Weave',
  description: 'Woven rounded ribs shaded as cylinders with over/under crossings and contact shadows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const weaveCount = Math.max(2, Math.round(getParam(options, paramDefs, 'weaveCount')));
    const highlightSharpness = getParam(options, paramDefs, 'highlightSharpness');
    const curveDepth = getParam(options, paramDefs, 'curveDepth');
    const weaveLift = getParam(options, paramDefs, 'weaveLift');
    const contactShadow = getParam(options, paramDefs, 'contactShadow');

    const cell = Math.max(width, height) / weaveCount;
    const ribW = cell * 0.62;
    // Center-anchor the weave lattice so the central crossing stays put as the cell size
    // changes — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Per-axis rib color (unconditional draws to keep PRNG stable).
    const hColor = fgColors[Math.floor(rand() * fgColors.length)];
    const vColor = fgColors[Math.floor(rand() * fgColors.length)];

    // Slices to shade a rib across its width.
    const drawRibSeg = (
      x: number,
      y: number,
      w: number,
      h: number,
      horizontal: boolean,
      color: string,
    ): void => {
      const span = horizontal ? h : w;
      // Capped at 64 so per-rib fill cost stays resolution-independent at 4K (pgen#2913 item 6).
      const slices = Math.max(5, Math.min(64, Math.ceil(span)));
      for (let s = 0; s < slices; s++) {
        const n = (s / (slices - 1)) * 2 - 1;
        const curve = Math.pow(1 - Math.abs(n), highlightSharpness);
        const lift = (curve - 0.5) * 2 * curveDepth;
        ctx.fillStyle = lift >= 0 ? lighten(color, lift) : darken(color, -lift);
        if (horizontal) {
          ctx.fillRect(x, y + (s / slices) * h, w, h / slices + 1);
        } else {
          ctx.fillRect(x + (s / slices) * w, y, w / slices + 1, h);
        }
      }
    };

    // Pass 1: under-strands. A crossing weaves over when (col+row) is even -> the
    // vertical rib goes over there; otherwise the horizontal rib goes over.
    // Draw horizontals first (full length), then verticals over them, but at each
    // crossing redraw the over-strand to lift it. Simpler: draw both full, then
    // overpaint the over-strand segment at every crossing with a lift offset + shadow.

    // Horizontal ribs (full).
    for (let row = -2; row < rows; row++) {
      const cy = row * cell + cell / 2 + oy;
      if (cy < -cell || cy > height + cell) continue;
      drawRibSeg(-cell, cy - ribW / 2, width + cell * 2, ribW, true, hColor);
    }
    // Vertical ribs (full).
    for (let col = -2; col < cols; col++) {
      const cx = col * cell + cell / 2 + ox;
      if (cx < -cell || cx > width + cell) continue;
      drawRibSeg(cx - ribW / 2, -cell, ribW, height + cell * 2, false, vColor);
    }

    // Overpaint the over-strand at each crossing, displaced upward by weaveLift and
    // casting a contact shadow band onto the under-strand just beyond the crossing.
    const liftPx = weaveLift * cell;
    for (let row = -2; row < rows; row++) {
      const cy = row * cell + cell / 2 + oy;
      if (cy < -cell || cy > height + cell) continue;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        if (cx < -cell || cx > width + cell) continue;

        const vOver = ((col + row) & 1) === 0;
        if (vOver) {
          // Vertical strand passes over: shadow the horizontal rib at the crossing,
          // then redraw the vertical rib segment lifted (brighter crest).
          if (contactShadow > 0) {
            ctx.fillStyle = darken(hColor, contactShadow);
            ctx.fillRect(cx - ribW / 2 - 1, cy - ribW / 2, ribW + 2, ribW);
          }
          drawRibSeg(cx - ribW / 2, cy - ribW / 2 - liftPx, ribW, ribW + liftPx, false, vColor);
        } else {
          if (contactShadow > 0) {
            ctx.fillStyle = darken(vColor, contactShadow);
            ctx.fillRect(cx - ribW / 2, cy - ribW / 2 - 1, ribW, ribW + 2);
          }
          drawRibSeg(cx - ribW / 2 - liftPx, cy - ribW / 2, ribW + liftPx, ribW, true, hColor);
        }
      }
    }
  },
};
