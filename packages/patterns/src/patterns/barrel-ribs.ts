import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (A-type): rib count across the field. Fewer ribs = fatter barrels.
  {
    key: 'ribCount',
    label: 'Rib Count (Granularity)',
    type: 'slider',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 11,
  },
  // Highlight sharpness — exponent of the cylindrical brightness curve. Higher = tighter,
  // glossier highlight band near the rib top; lower = soft matte rounding.
  {
    key: 'highlightSharpness',
    label: 'Highlight Sharpness',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2.4,
  },
  // Curvature depth — peak lighten / darken amount from highlight to rim. Drives how
  // round (vs flat) each band reads.
  {
    key: 'curveDepth',
    label: 'Curvature Depth',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.42,
  },
  // Parallax displacement: per-row horizontal phase offset that grows with depth, so
  // stacked ribs at different depths slide relative to each other (displacement cue).
  {
    key: 'parallaxShift',
    label: 'Parallax Shift',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Number of compressed surface seams drawn near the curved rim of each barrel — the
  // motif that visually compresses toward the edges to sell the rounding.
  {
    key: 'seamCount',
    label: 'Rim Seams',
    type: 'slider',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
];

/**
 * Barrel ribs — horizontal bands shaded as cylinders/barrels. Each band is filled
 * with a vertical cylindrical brightness gradient (bright highlight near the top,
 * darkening to both curved edges) so it reads as a rounded log lying on its side.
 * Surface seams are compressed toward the rim. A depth-driven parallax shift slides
 * successive bands horizontally, giving a real displacement depth cue on top of the
 * curvature shading.
 */
// scheme-mode: semantic — bg + per-rib base color (curvature-shaded) from fg pool
export const barrelRibs: PatternGenerator = {
  name: 'barrel-ribs',
  displayName: 'Barrel Ribs',
  description: 'Horizontal bands shaded like rounded barrels with a cylindrical highlight gradient and depth-parallax slide',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const ribCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ribCount')));
    const highlightSharpness = getParam(options, paramDefs, 'highlightSharpness');
    const curveDepth = getParam(options, paramDefs, 'curveDepth');
    const parallaxShift = getParam(options, paramDefs, 'parallaxShift');
    const seamCount = Math.max(0, Math.round(getParam(options, paramDefs, 'seamCount')));

    const ribH = Math.max(width, height) / ribCount;
    // Anchor the rib stack about the canvas center so the central barrel stays put as
    // ribCount changes its size — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, ribH);

    const rows = Math.ceil(height / ribH) + 4;
    // Number of horizontal shading slices per barrel — enough to read smoothly at 64px.
    // Capped at 64 so per-band fill cost stays resolution-independent at 4K (pgen#2913 item 6).
    const slices = Math.max(6, Math.min(64, Math.ceil(ribH)));

    // Pre-roll per-rib base color so each barrel is a distinct palette hue.
    const ribColor: string[] = [];
    for (let row = -2; row < rows; row++) {
      ribColor.push(fgColors[Math.floor(rand() * fgColors.length)]);
    }

    for (let row = -2; row < rows; row++) {
      const top = row * ribH + oy;
      if (top > height + ribH || top + ribH < -ribH) continue;

      const base = ribColor[wrapIndex(row + 2, ribColor.length)];
      // Parallax: deeper rows (further down the stack) slide further — a displacement
      // offset proportional to row depth, not just shading. Wrapped modulo ribH so the
      // band always covers the full canvas (the fillRect carries a ±ribH margin) and
      // never opens an edge gap on deep rows, while still varying per row.
      const shift = (parallaxShift * ribH * (row * 0.5)) % ribH;

      // Vertical cylindrical gradient across the band height.
      for (let s = 0; s < slices; s++) {
        const sy = top + (s / slices) * ribH;
        const sh = ribH / slices + 1;
        // n in [-1,1]: -1 = top edge, 0 = center, +1 = bottom edge.
        const n = (s / (slices - 1)) * 2 - 1;
        // Cylinder lift: brightest just above center, falling to both rims.
        const curve = Math.pow(1 - Math.abs(n), highlightSharpness);
        const lift = (curve - 0.5) * 2 * curveDepth;
        const color = lift >= 0 ? lighten(base, lift) : darken(base, -lift);
        ctx.fillStyle = color;
        ctx.fillRect(-ribH + shift, sy, width + ribH * 2, sh);
      }

      // Rim seams: thin darker lines compressed toward the top & bottom curved edges.
      if (seamCount > 0) {
        ctx.fillStyle = darken(base, curveDepth + 0.15);
        for (let k = 1; k <= seamCount; k++) {
          const frac = k / (seamCount + 1);
          // Push seams toward the rim (edges) via a squared compression of the fraction.
          const comp = frac * frac;
          const yTop = top + comp * (ribH * 0.5);
          const yBot = top + ribH - comp * (ribH * 0.5);
          ctx.fillRect(-ribH + shift, yTop, width + ribH * 2, 0.75);
          ctx.fillRect(-ribH + shift, yBot, width + ribH * 2, 0.75);
        }
      }
    }
  },
};
