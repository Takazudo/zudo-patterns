import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 24, step: 1, defaultValue: 10 },
  // Length of the solid extruded cylinder shadow, in dot-radius units.
  { type: 'slider', key: 'shadowLength', label: 'Shadow Length', min: 0.5, max: 6, step: 0.25, defaultValue: 2.5 },
  // Extrusion / light direction in degrees (constant for the whole field).
  { type: 'slider', key: 'lightAngle', label: 'Light Angle', min: 0, max: 360, step: 5, defaultValue: 45, advanced: true },
  // Dot radius as a fraction of half the tile.
  { type: 'slider', key: 'dotRadius', label: 'Dot Radius', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.55, advanced: true },
  // Darken factor applied to the extruded shadow cylinder.
  { type: 'slider', key: 'shadowDarkness', label: 'Shadow Darkness', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.55, advanced: true },
];

/**
 * Solid-shadow dots — a grid of circles, each casting a SOLID extruded
 * cylinder shadow along one fixed light vector. The shadow is the dot's
 * silhouette swept into a capsule (two end caps + a connecting band) in the
 * light direction, drawn UNDER the dot so each circle floats off the plane.
 * Constant extrusion direction + per-dot color = the depth cue. Drawn
 * back-to-front along the light axis so capsules overlap correctly.
 */
// scheme-mode: semantic — bg + dot face / darkened cylinder shadow from fg pool
export const solidShadowDots: PatternGenerator = {
  name: 'solid-shadow-dots',
  displayName: 'Solid-shadow Dots',
  description: 'Circles each casting a solid extruded cylinder shadow along one direction',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const shadowLength = getParam(options, paramDefs, 'shadowLength');
    const lightAngle = (getParam(options, paramDefs, 'lightAngle') * Math.PI) / 180;
    const dotRadiusFrac = getParam(options, paramDefs, 'dotRadius');
    const shadowDarkness = getParam(options, paramDefs, 'shadowDarkness');

    const tile = Math.max(width, height) / gridDivisions;
    const radius = (tile / 2) * dotRadiusFrac;
    const dx = Math.cos(lightAngle);
    const dy = Math.sin(lightAngle);
    const sweep = radius * shadowLength;
    const ex = dx * sweep;
    const ey = dy * sweep;

    const { ox, oy } = centeredGridOrigin(width, height, tile);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    type Cell = { cx: number; cy: number; color: string; depth: number };
    const cells: Cell[] = [];
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + ox + tile / 2;
        const cy = row * tile + oy + tile / 2;
        // Consume rand() unconditionally for color choice.
        const color = fgColors[Math.floor(rand() * fgColors.length)];
        if (cx < -tile - sweep || cx > width + tile + sweep) continue;
        if (cy < -tile - sweep || cy > height + tile + sweep) continue;
        const depth = cx * dx + cy * dy;
        cells.push({ cx, cy, color, depth });
      }
    }
    // Back-to-front along the light axis: smaller projection draws first.
    cells.sort((a, b) => a.depth - b.depth);

    for (const cell of cells) {
      // Solid cylinder shadow: capsule = near cap + connecting band + far cap.
      ctx.fillStyle = darken(cell.color, shadowDarkness);
      // Perpendicular to the sweep for the band edges.
      const px = -dy * radius;
      const py = dx * radius;
      ctx.beginPath();
      ctx.moveTo(cell.cx + px, cell.cy + py);
      ctx.lineTo(cell.cx + px + ex, cell.cy + py + ey);
      ctx.lineTo(cell.cx - px + ex, cell.cy - py + ey);
      ctx.lineTo(cell.cx - px, cell.cy - py);
      ctx.closePath();
      ctx.fill();
      // Far cap.
      ctx.beginPath();
      ctx.arc(cell.cx + ex, cell.cy + ey, radius, 0, Math.PI * 2);
      ctx.fill();
      // Near cap (under the dot, completes the capsule).
      ctx.beginPath();
      ctx.arc(cell.cx, cell.cy, radius, 0, Math.PI * 2);
      ctx.fill();

      // Dot face on top.
      ctx.fillStyle = cell.color;
      ctx.beginPath();
      ctx.arc(cell.cx, cell.cy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
