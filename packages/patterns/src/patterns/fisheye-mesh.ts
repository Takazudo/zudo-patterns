import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 8, max: 40, step: 1, defaultValue: 20 },
  // bulgeStrength: fisheye outward displacement at the center, as a fraction of
  // the lens radius. The radial warp gradient is the depth cue.
  { type: 'slider', key: 'bulgeStrength', label: 'Bulge Strength', min: 0, max: 0.9, step: 0.05, defaultValue: 0.5 },
  // lensRadius: radius of the fisheye lens as a fraction of half the diagonal.
  { type: 'slider', key: 'lensRadius', label: 'Lens Radius', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1.0 },
  // lineWidth: stroke width of the mesh lines in pixels.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 4, step: 0.25, defaultValue: 1.5 },
];

/**
 * Fisheye Mesh — a square mesh of grid lines warped by a fisheye lens. Each
 * mesh vertex is displaced radially outward (most at the center, none at the
 * rim), so the central cells balloon while the edge cells compress — the
 * classic bulging-glass distortion of a wide-angle lens. Lines near the bulge
 * apex are drawn brighter and thicker to read as nearer the viewer.
 */
// scheme-mode: semantic — bg + mesh line color brightened toward the bulge apex
export const fisheyeMesh: PatternGenerator = {
  name: 'fisheye-mesh',
  displayName: 'Fisheye Mesh',
  description: 'A mesh warped by a fisheye lens — central cells balloon outward, edge cells compress',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const bulgeStrength = getParam(options, paramDefs, 'bulgeStrength');
    const lensRadiusFrac = getParam(options, paramDefs, 'lensRadius');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.sqrt(width * width + height * height) / 2;
    const lensR = Math.max(1, halfDiag * lensRadiusFrac);

    // rand() consumed unconditionally for PRNG stability — picks the mesh line color.
    const lineColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    // Fisheye displacement of one grid coordinate. Center pushed out most,
    // clamped at the rim so the warp never folds or blanks small canvases.
    const warp = (gx: number, gy: number): { x: number; y: number; t: number } => {
      const dx = gx - cx;
      const dy = gy - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const t = Math.min(1, dist / lensR);
      const push = bulgeStrength * Math.cos((t * Math.PI) / 2);
      const ux = dist > 0.0001 ? dx / dist : 0;
      const uy = dist > 0.0001 ? dy / dist : 0;
      return { x: gx + ux * push * lensR, y: gy + uy * push * lensR, t };
    };

    ctx.lineCap = 'round';

    // Horizontal mesh lines (constant row), warped vertex-by-vertex.
    for (let row = -2; row < rows; row++) {
      const gy = row * cell + oy;
      let prev = warp(-2 * cell + ox, gy);
      for (let col = -1; col < cols; col++) {
        const gx = col * cell + ox;
        const cur = warp(gx, gy);
        strokeSeg(ctx, prev, cur, lineColor, lineWidth);
        prev = cur;
      }
    }

    // Vertical mesh lines (constant col), warped vertex-by-vertex.
    for (let col = -2; col < cols; col++) {
      const gx = col * cell + ox;
      let prev = warp(gx, -2 * cell + oy);
      for (let row = -1; row < rows; row++) {
        const gy = row * cell + oy;
        const cur = warp(gx, gy);
        strokeSeg(ctx, prev, cur, lineColor, lineWidth);
        prev = cur;
      }
    }
  },
};

function strokeSeg(
  ctx: CanvasRenderingContext2D,
  a: { x: number; y: number; t: number },
  b: { x: number; y: number; t: number },
  color: string,
  baseWidth: number,
): void {
  // Brighter and thicker near the bulge apex (low t), fading toward the rim.
  const t = (a.t + b.t) / 2;
  ctx.strokeStyle = lighten(darken(color, t * 0.35), (1 - t) * 0.5);
  ctx.lineWidth = Math.max(0.4, baseWidth * (1 + (1 - t) * 0.8));
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}
