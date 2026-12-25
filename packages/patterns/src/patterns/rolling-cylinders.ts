import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (A-type): number of stacked log rows. Fewer rows = fatter logs.
  {
    key: 'rowCount',
    label: 'Log Rows (Granularity)',
    type: 'slider',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  // Highlight sharpness — exponent of the horizontal cylinder gradient across each log.
  {
    key: 'highlightSharpness',
    label: 'Highlight Sharpness',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2.2,
  },
  // Curvature depth — peak lighten/darken from the log's highlight crest to its sides.
  {
    key: 'curveDepth',
    label: 'Curvature Depth',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Near/far size gradient: how much logs grow from the far (top) row to the near
  // (bottom) row. The size-by-depth ramp is the parallax-displacement cue.
  {
    key: 'depthScale',
    label: 'Near/Far Size',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  // Brick-style horizontal offset between alternating rows of logs.
  {
    key: 'rowOffset',
    label: 'Row Stagger',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Rolling cylinders — rows of cylinders rendered as a stack of logs seen from the
 * side. Each log is a rounded tube shaded with a horizontal cylindrical gradient
 * (bright crest down the middle, darkening to both rounded ends). A near/far size
 * gradient enlarges lower rows and shrinks upper ones, and alternating rows are
 * staggered, so the field has a genuine parallax-displacement depth cue layered on
 * the curvature shading.
 */
// scheme-mode: semantic — bg + per-log base color (cylinder-shaded) from fg pool
export const rollingCylinders: PatternGenerator = {
  name: 'rolling-cylinders',
  displayName: 'Rolling Cylinders',
  description: 'Rows of stacked logs shaded as rounded cylinders, scaled by depth for a near/far parallax field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.max(2, Math.round(getParam(options, paramDefs, 'rowCount')));
    const highlightSharpness = getParam(options, paramDefs, 'highlightSharpness');
    const curveDepth = getParam(options, paramDefs, 'curveDepth');
    const depthScale = getParam(options, paramDefs, 'depthScale');
    const rowOffset = getParam(options, paramDefs, 'rowOffset');

    const baseRowH = Math.max(width, height) / rowCount;
    // Center-anchor the vertical row phase so the central log row stays put as rowCount
    // changes — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, baseRowH);

    const rows = Math.ceil(height / baseRowH) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * baseRowH + baseRowH / 2 + oy;
      if (cy < -baseRowH * 2 || cy > height + baseRowH * 2) continue;

      // Depth in [0,1]: 0 = far (top), 1 = near (bottom). Drives the size gradient.
      const depth = (cy / height + 1) / 2;
      const logH = baseRowH * (1 + (depth - 0.5) * 2 * depthScale);
      // Log length (horizontal cylinder radius) — near logs are wider too.
      const logW = baseRowH * (0.9 + depth * depthScale);

      // Stagger alternating rows; near rows shift slightly more (parallax displacement).
      const stagger = (row % 2 === 0 ? 0 : rowOffset) * logW * (0.6 + depth * 0.4);
      const cols = Math.ceil(width / logW) + 4;

      for (let col = -2; col < cols; col++) {
        const cx = col * logW + logW / 2 + stagger;
        // Per-log color: draw rand() BEFORE the offscreen cull so the PRNG sequence
        // stays stable regardless of how many columns are culled.
        const color = fgColors[Math.floor(rand() * fgColors.length)];
        if (cx < -logW * 2 || cx > width + logW * 2) continue;
        drawLog(ctx, cx, cy, logW, logH, color, highlightSharpness, curveDepth);
      }
    }
  },
};

function drawLog(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  fullH: number,
  color: string,
  highlightSharpness: number,
  curveDepth: number,
): void {
  const x0 = cx - halfW;
  const top = cy - fullH / 2;
  // Vertical strips across the log width form the horizontal cylinder gradient.
  // Capped at 64 so per-log fill cost stays resolution-independent at 4K (pgen#2913 item 6).
  const strips = Math.max(6, Math.min(64, Math.ceil(halfW * 2)));
  const stripW = (halfW * 2) / strips + 1;
  for (let s = 0; s < strips; s++) {
    // n in [-1,1] across width: 0 = crest (center), ±1 = rounded ends.
    const n = (s / (strips - 1)) * 2 - 1;
    const curve = Math.pow(1 - Math.abs(n), highlightSharpness);
    const lift = (curve - 0.5) * 2 * curveDepth;
    ctx.fillStyle = lift >= 0 ? lighten(color, lift) : darken(color, -lift);
    ctx.fillRect(x0 + (s / strips) * halfW * 2, top, stripW, fullH);
  }
}
