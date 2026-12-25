import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (A-type): number of vertical slats. Fewer = wider slats.
  {
    key: 'slatCount',
    label: 'Slat Count (Granularity)',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 13,
  },
  // Highlight sharpness — exponent of the per-slat cylinder gradient.
  {
    key: 'highlightSharpness',
    label: 'Highlight Sharpness',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.25,
    defaultValue: 2.6,
  },
  // Curvature depth — peak lighten/darken from each slat's lit face to its shaded edge.
  {
    key: 'curveDepth',
    label: 'Curvature Depth',
    type: 'slider',
    min: 0.1,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.46,
  },
  // Wall curvature: bows the whole slat row like a cylinder wall, so the lighting crest
  // sweeps across the wall and edge slats compress. The cross-wall highlight migration
  // plus edge compression is the parallax-displacement cue (slats turn away from view).
  {
    key: 'wallCurve',
    label: 'Wall Curvature',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Thin groove gap between adjacent slats.
  {
    key: 'grooveWidth',
    label: 'Groove Width',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.08,
    advanced: true,
  },
];

/**
 * Curved slat wall — vertical slats curved like the inside of a cylinder wall. Each
 * slat is shaded with a horizontal cylinder gradient (bright lit face, darkening to its
 * curved edges). On top of that, a global wall curvature compresses slat WIDTH toward
 * the wall's left/right edges (slats turning away from the viewer) and migrates the
 * brightest highlight to the wall center — a real perspective displacement that pairs
 * with the per-slat curvature shading.
 */
// scheme-mode: semantic — bg + per-slat color (cylinder-shaded) from fg pool
export const curvedSlatWall: PatternGenerator = {
  name: 'curved-slat-wall',
  displayName: 'Curved Slat Wall',
  description: 'Vertical slats curved like a cylinder wall, width-compressed at the edges with a sweeping highlight',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const slatCount = Math.max(2, Math.round(getParam(options, paramDefs, 'slatCount')));
    const highlightSharpness = getParam(options, paramDefs, 'highlightSharpness');
    const curveDepth = getParam(options, paramDefs, 'curveDepth');
    const wallCurve = getParam(options, paramDefs, 'wallCurve');
    const grooveWidth = getParam(options, paramDefs, 'grooveWidth');

    const baseSlat = Math.max(width, height) / slatCount;
    // Center-anchor the slat phase so the central slat stays put as slat width changes.
    const { ox } = centeredGridOrigin(width, height, baseSlat);

    const cols = Math.ceil(width / baseSlat) + 4;

    // Pre-roll per-slat color.
    const slatColor: string[] = [];
    for (let col = -2; col < cols; col++) {
      slatColor.push(fgColors[Math.floor(rand() * fgColors.length)]);
    }

    for (let col = -2; col < cols; col++) {
      // Nominal (flat) slat center x.
      const flatCx = col * baseSlat + baseSlat / 2 + ox;
      // u in [-1,1]: position of this slat across the wall (for the curvature warp).
      const u = (flatCx / width) * 2 - 1;
      // Cylinder-wall warp: map the flat x through a sine so positions bunch toward the
      // edges. cx is the displaced (perspective) center; widthScale compresses edge slats.
      const warped = Math.sin((u * Math.PI) / 2);
      const cx = ((warped * wallCurve + u * (1 - wallCurve)) + 1) / 2 * width;
      // Width compression: cos profile -> full width at center, narrow at edges.
      const widthScale = 1 - wallCurve * (1 - Math.cos((u * Math.PI) / 2));
      const slatW = baseSlat * Math.max(0.05, widthScale);

      if (cx + slatW < -baseSlat || cx - slatW > width + baseSlat) continue;

      const base = slatColor[wrapIndex(col + 2, slatColor.length)];
      // Wall-level brightness migration: brightest at wall center (u=0), darker at edges.
      const wallLift = (1 - Math.abs(u)) * wallCurve * curveDepth * 0.6;

      const groove = slatW * grooveWidth;
      const x0 = cx - slatW / 2 + groove / 2;
      const innerW = slatW - groove;
      // Capped at 64 so per-slat fill cost stays resolution-independent at 4K (pgen#2913 item 6).
      const strips = Math.max(4, Math.min(64, Math.ceil(innerW)));
      for (let s = 0; s < strips; s++) {
        // n in [-1,1] across slat width: 0 = lit face, ±1 = curved edges.
        const n = (s / (strips - 1)) * 2 - 1;
        const curve = Math.pow(1 - Math.abs(n), highlightSharpness);
        const lift = (curve - 0.5) * 2 * curveDepth + wallLift;
        ctx.fillStyle = lift >= 0 ? lighten(base, lift) : darken(base, -lift);
        ctx.fillRect(x0 + (s / strips) * innerW, 0, innerW / strips + 1, height);
      }
    }
  },
};
