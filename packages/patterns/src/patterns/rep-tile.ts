import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // maxDepth: recursion-depth count whose key misses the needle list →
    // heuristic 'stepped'. Pin 'structural' for parity with penrose 'subdivisions'.
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
    modulationProfile: 'structural',
  },
  {
    key: 'gap',
    label: 'Gap',
    type: 'slider',
    min: 0,
    max: 30,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
  // [hardcoded-const] Top-level L orientation: missing quadrant 0=TL,1=TR,2=BL,3=BR (pgen#2460).
  // Was hardcoded to 3 (BR); default preserves current look.
  {
    key: 'orientation',
    label: 'L Orientation',
    type: 'select',
    options: [
      { value: 0, label: 'TL missing' },
      { value: 1, label: 'TR missing' },
      { value: 2, label: 'BL missing' },
      { value: 3, label: 'BR missing' },
    ],
    defaultValue: 3,
  },
];

interface Pt {
  x: number;
  y: number;
}

/**
 * Rep-tile (L-tromino). An L-tromino is a rep-4 shape: it tiles into four
 * half-scale copies of itself. Recursively subdivide the bounding square's
 * L-tromino into four quadrant copies down to a bounded depth, filling each
 * leaf L with a palette color keyed to its recursion depth.
 */
// scheme-mode: semantic — bg backdrop, L-tromino leaves filled from fg pool by depth
export const repTile: PatternGenerator = {
  name: 'rep-tile',
  displayName: 'Rep-tile',
  description: 'L-shaped tiles that each split into four smaller copies of themselves, nesting fractally with colors keyed to depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colors = shuffleArray(fgColors, rand);
    const colorFor = (depth: number): string => colors[depth % colors.length];

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const gapFrac = getParam(options, paramDefs, 'gap') / 100;
    const granularity = getParam(options, paramDefs, 'granularity');

    // Bounding square always covers the canvas; granularity drives recursion depth
    // via the locked log mapping below (NB: >1 => FEWER, larger Ls — see caveat).
    const size = Math.max(width, height);
    const ox = (width - size) / 2;
    const oy = (height - size) / 2;

    // Bound depth so the smallest L cell stays >= ~1px (terminates, non-empty).
    // Log mapping locked by spec pgen#2095: depth = userDepth − log2(granularity),
    // an identity substitution of the old zoom formula. NOTE: this means higher
    // granularity yields FEWER/larger Ls (coarser) — opposite of the other four
    // patterns in this batch. Preserved verbatim for migration parity; flagged
    // for a possible direction-normalization follow-up (pgen#2106 report).
    const sizeCap = Math.floor(Math.log(Math.max(1, size)) / Math.log(2));
    const grainedDepth = Math.round(userDepth - Math.log2(granularity));
    const maxDepth = Math.max(1, Math.min(grainedDepth, sizeCap));

    // Draw an L-tromino occupying 3 of the 4 quadrants of [x,y, s×s],
    // with the `missing` quadrant (0=TL,1=TR,2=BL,3=BR) left empty.
    const drawL = (x: number, y: number, s: number, missing: number, depth: number): void => {
      const h = s / 2;
      const pad = h * gapFrac;
      ctx.fillStyle = colorFor(depth);
      const quads: Pt[] = [
        { x, y }, // TL
        { x: x + h, y }, // TR
        { x, y: y + h }, // BL
        { x: x + h, y: y + h }, // BR
      ];
      for (let q = 0; q < 4; q++) {
        if (q === missing) continue;
        ctx.fillRect(quads[q].x + pad, quads[q].y + pad, h - pad * 2, h - pad * 2);
      }
    };

    const recurse = (x: number, y: number, s: number, missing: number, depth: number): void => {
      const h = s / 2;
      if (depth >= maxDepth || h < 1.5) {
        drawL(x, y, s, missing, depth);
        return;
      }
      // Each of the 3 occupied quadrants holds a half-scale L-tromino, oriented
      // so the four sub-Ls assemble back into the parent's L shape.
      const quads: { x: number; y: number; missing: number }[] = [
        { x, y, missing: 3 }, // TL sub-L missing its BR corner
        { x: x + h, y, missing: 2 }, // TR sub-L missing its BL corner
        { x, y: y + h, missing: 1 }, // BL sub-L missing its TR corner
        { x: x + h, y: y + h, missing: 0 }, // BR sub-L missing its TL corner
      ];
      for (let q = 0; q < 4; q++) {
        if (q === missing) continue;
        recurse(quads[q].x, quads[q].y, h, quads[q].missing, depth + 1);
      }
    };

    // Top-level L orientation (pgen#2460: exposed as select, default=3=BR-missing preserves original look).
    // quadrant layout: 0=TL (ox,oy), 1=TR (ox+s/2,oy), 2=BL (ox,oy+s/2), 3=BR (ox+s/2,oy+s/2)
    const orientation = getParam(options, paramDefs, 'orientation');
    // Opposite corner index fills the gap.
    const opposite = 3 - orientation;
    const missingX = (orientation === 1 || orientation === 3) ? size / 2 : 0;
    const missingY = (orientation === 2 || orientation === 3) ? size / 2 : 0;
    // Top-level: a full square split into an L (missing `orientation` corner).
    recurse(ox, oy, size, orientation, 0);
    // Fill the seed's missing quadrant with its own L so the canvas reads full.
    recurse(ox + missingX, oy + missingY, size / 2, opposite, 1);
  },
};
