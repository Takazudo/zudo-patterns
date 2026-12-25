import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // B-type granularity: scales the tile size (higher = larger / fewer tunnels).
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Tiles across the larger canvas axis — each tile is its own frame tunnel.
  { type: 'slider', key: 'tunnelCols', label: 'Tunnel Columns', min: 1, max: 8, step: 1, defaultValue: 3 },
  // How many concentric frames recede to each tile's center.
  { type: 'slider', key: 'frameCount', label: 'Frame Count', min: 3, max: 14, step: 1, defaultValue: 8 },
  // Fraction each inner frame shrinks relative to its parent (the inward step).
  { type: 'slider', key: 'shrink', label: 'Shrink Step', min: 0.6, max: 0.92, step: 0.01, defaultValue: 0.82 },
  // How much each deeper frame darkens — the recession depth cue.
  { type: 'slider', key: 'depthDarken', label: 'Depth Darken', min: 0, max: 0.85, step: 0.05, defaultValue: 0.5 },
];

/**
 * Frame Tunnel — a tiled GRID of independent rectangular frame-tunnels. Each
 * tile draws concentric filled (overdraw) rectangles shrinking toward its own center and
 * darkening with depth, so every cell reads as a small tunnel of frames boring
 * inward. Distinct from `nested-frames` (one filled tunnel filling the whole
 * canvas, off-center vanishing point) — here many small FILLED tunnels tile
 * the plane and recede to each tile's own center.
 */
// scheme-mode: semantic — bg + per-tile frame color, darkened per recession level
export const frameTunnel: PatternGenerator = {
  name: 'frame-tunnel',
  displayName: 'Frame Tunnel',
  description: 'A grid of nested rectangular frames receding to each tile center, darkening inward like rows of small tunnels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tunnelCols = Math.max(1, Math.round(getParam(options, paramDefs, 'tunnelCols')));
    const frameCount = Math.max(3, Math.round(getParam(options, paramDefs, 'frameCount')));
    const shrink = getParam(options, paramDefs, 'shrink');
    const depthDarken = getParam(options, paramDefs, 'depthDarken');

    // Tile size driven by granularity (higher granularity = larger tiles).
    const tile = (Math.max(width, height) / tunnelCols) / granularity;
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    const colorBase = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * tile + ox;
        const y0 = row * tile + oy;
        // Pull a rand() draw unconditionally for per-tile color jitter (PRNG stability).
        const jitter = Math.floor(rand() * fgColors.length);
        if (x0 < -tile || x0 > width + tile || y0 < -tile || y0 > height + tile) continue;

        const cx = x0 + tile / 2;
        const cy = y0 + tile / 2;
        const baseColor = fgColors[wrapIndex(colorBase + col + row + jitter, fgColors.length)];

        // Draw concentric frames outer→inner; inner steps shrink and darken.
        let fw = tile * 0.94;
        let fh = tile * 0.94;
        for (let i = 0; i < frameCount; i++) {
          const t = i / Math.max(1, frameCount - 1);
          ctx.fillStyle = darken(baseColor, depthDarken * t);
          ctx.fillRect(cx - fw / 2, cy - fh / 2, fw, fh);
          // Each deeper, darker rect overdraws the center, leaving the parent's
          // border showing as a ring — the concentric frames read as a tunnel.
          fw *= shrink;
          fh *= shrink;
        }
      }
    }
  },
};
