import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 8, max: 36, step: 1, defaultValue: 16 },
  // sphereRadius: radius of the projected sphere as a fraction of half the diagonal.
  // Beyond it studs fall to the rim (size/spacing compressed).
  { type: 'slider', key: 'sphereRadius', label: 'Sphere Radius', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1.0 },
  // studSize: base stud radius as a fraction of the cell.
  { type: 'slider', key: 'studSize', label: 'Stud Size', min: 0.15, max: 0.6, step: 0.02, defaultValue: 0.4 },
  // shading: strength of the spherical light/shadow gradient across each stud.
  { type: 'slider', key: 'shading', label: 'Shading', min: 0, max: 0.9, step: 0.05, defaultValue: 0.5 },
];

/**
 * Sphere Stud Grid — circular studs mapped onto the visible hemisphere of a
 * sphere. Studs near the center sit on the pole (largest, widely spaced);
 * toward the rim the sphere curves away from the viewer so studs shrink and
 * crowd together (foreshortening). A spherical highlight on each stud and the
 * size/spacing falloff give the bulging-ball depth.
 */
// scheme-mode: semantic — bg + per-stud fg color with spherical shading
export const sphereStudGrid: PatternGenerator = {
  name: 'sphere-stud-grid',
  displayName: 'Sphere Stud Grid',
  description: 'Studs mapped over a sphere — large and spread at the pole, shrinking and crowding to the foreshortened rim',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const sphereRadiusFrac = getParam(options, paramDefs, 'sphereRadius');
    const studSizeFrac = getParam(options, paramDefs, 'studSize');
    const shading = getParam(options, paramDefs, 'shading');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / cell) + 6;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.sqrt(width * width + height * height) / 2;
    const sphereR = Math.max(1, halfDiag * sphereRadiusFrac);

    for (let row = -3; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        const gx = col * cell + ox;
        const gy = row * cell + oy;

        const dx = gx - cx;
        const dy = gy - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        // Map flat grid distance onto the sphere via an arcsine so spacing
        // compresses toward the rim (foreshortening). Clamp at the rim so the
        // mapping never goes undefined and never blanks small canvases.
        const t = Math.min(1, dist / sphereR);
        const angle = Math.asin(t); // 0 at pole → π/2 at rim
        // z-component of the surface normal: 1 at pole, 0 at rim — the depth cue.
        const z = Math.cos(angle);
        // Project the grid point onto the curved surface: sin(angle) pulls
        // outer rings inward, crowding studs near the rim.
        const proj = t > 0.0001 ? (Math.sin(angle) * sphereR) / dist : 1;
        const sx = cx + dx * proj;
        const sy = cy + dy * proj;

        const colorIndex = Math.floor(rand() * fgColors.length);

        if (sx < -cell || sx > width + cell || sy < -cell || sy > height + cell) continue;

        // Studs shrink toward the rim as the surface tilts away (∝ z).
        const r = Math.max(0.5, cell * studSizeFrac * (0.35 + 0.65 * z));

        const base = fgColors[colorIndex % fgColors.length];
        // Spherical light: lit at the pole, shaded toward the rim.
        const fill = lighten(darken(base, (1 - z) * shading), z * shading * 0.6);

        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
