import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (A-type): spools across the field. Fewer = larger tube ends.
  {
    key: 'spoolCount',
    label: 'Spool Count (Granularity)',
    type: 'slider',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  // Highlight sharpness — exponent of the radial cylinder gradient (rim glossiness).
  {
    key: 'highlightSharpness',
    label: 'Highlight Sharpness',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2.5,
  },
  // Curvature depth — peak lighten/darken from each tube's bright face to its dark rim.
  {
    key: 'curveDepth',
    label: 'Curvature Depth',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  // Concentric winding rings drawn per spool end, compressed toward the rim.
  {
    key: 'ringCount',
    label: 'Winding Rings',
    type: 'slider',
    min: 0,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  // Depth jitter: per-spool front/back displacement. Nearer spools draw larger and on
  // top — the staggered-depth offset is the parallax-displacement cue.
  {
    key: 'depthSpread',
    label: 'Depth Spread',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
];

/**
 * Spool bundle — a packed bundle of cylindrical spools/tubes seen end-on. Each circular
 * end is shaded with a radial cylinder gradient (an off-center highlight falling to a
 * dark curved rim) so it reads as the rounded end of a tube, with concentric winding
 * rings compressed toward the rim. Each spool carries a seeded depth: nearer spools are
 * drawn larger and painted last (on top), so the bundle has a real near/far
 * parallax-displacement stacking on top of the curvature shading.
 */
// scheme-mode: semantic — bg + per-spool tube color (radial cylinder shade) from fg pool
export const spoolBundle: PatternGenerator = {
  name: 'spool-bundle',
  displayName: 'Spool Bundle',
  description: 'A packed bundle of tube ends shaded with radial cylinder gradients and depth-stacked for parallax',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const spoolCount = Math.max(2, Math.round(getParam(options, paramDefs, 'spoolCount')));
    const highlightSharpness = getParam(options, paramDefs, 'highlightSharpness');
    const curveDepth = getParam(options, paramDefs, 'curveDepth');
    const ringCount = Math.max(0, Math.round(getParam(options, paramDefs, 'ringCount')));
    const depthSpread = getParam(options, paramDefs, 'depthSpread');

    const cell = Math.max(width, height) / spoolCount;
    const baseR = cell * 0.52;
    // Center-anchor the spool lattice so the central tube stays put as cell size changes.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Build all spools with a seeded per-spool depth, then paint back-to-front.
    type Spool = { cx: number; cy: number; r: number; depth: number; color: string };
    const spools: Spool[] = [];
    for (let row = -2; row < rows; row++) {
      // Hex-style stagger so the bundle packs tightly.
      const stagger = (row & 1) === 0 ? 0 : cell / 2;
      for (let col = -2; col < cols; col++) {
        const depth = rand(); // 0 = far, 1 = near (unconditional draw)
        const color = fgColors[Math.floor(rand() * fgColors.length)];
        const cx = col * cell + cell / 2 + stagger + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        // Near spools are larger (parallax size cue).
        const r = baseR * (1 + (depth - 0.5) * 2 * depthSpread);
        spools.push({ cx, cy, r, depth, color });
      }
    }
    // Painter's order: far (small depth) first, near (large depth) last/on top.
    spools.sort((a, b) => a.depth - b.depth);

    for (const sp of spools) {
      drawSpool(ctx, sp.cx, sp.cy, sp.r, sp.color, highlightSharpness, curveDepth, ringCount);
    }
  },
};

function drawSpool(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
  highlightSharpness: number,
  curveDepth: number,
  ringCount: number,
): void {
  // Radial cylinder shade via concentric fills from rim (dark) inward to face (bright).
  // Capped at 64 so per-spool fill cost stays resolution-independent at 4K (pgen#2913 item 6).
  const steps = Math.max(6, Math.min(64, Math.ceil(r)));
  for (let i = steps; i >= 0; i--) {
    const rr = (i / steps) * r;
    // t in [0,1]: 0 = center, 1 = rim. Bright face near center, dark at rim.
    const t = i / steps;
    const curve = Math.pow(1 - t, highlightSharpness);
    const lift = (curve - 0.5) * 2 * curveDepth;
    ctx.fillStyle = lift >= 0 ? lighten(color, lift) : darken(color, -lift);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(0.5, rr), 0, Math.PI * 2);
    ctx.fill();
  }

  // Winding rings compressed toward the rim (squared radius spacing).
  if (ringCount > 0) {
    ctx.strokeStyle = darken(color, curveDepth + 0.1);
    ctx.lineWidth = Math.max(0.5, r * 0.04);
    for (let k = 1; k <= ringCount; k++) {
      const frac = k / (ringCount + 1);
      const rr = r * Math.sqrt(frac); // sqrt spacing => rings bunch near the rim
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}
