import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 8, max: 36, step: 1, defaultValue: 15 },
  // domeRadius: radius of the dome as a fraction of half the diagonal.
  { type: 'slider', key: 'domeRadius', label: 'Dome Radius', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1.05 },
  // rivetSize: base rivet radius as a fraction of the cell.
  { type: 'slider', key: 'rivetSize', label: 'Rivet Size', min: 0.15, max: 0.6, step: 0.02, defaultValue: 0.42 },
  // lightAngle: direction of the directional highlight on each rivet (radians).
  { type: 'slider', key: 'lightAngle', label: 'Light Angle', min: 0, max: 6.28, step: 0.1, defaultValue: 2.4 },
  // highlight: strength of the offset specular highlight cap on each rivet.
  { type: 'slider', key: 'highlight', label: 'Highlight', min: 0, max: 0.9, step: 0.05, defaultValue: 0.55 },
];

/**
 * Dome Rivet Field — domed metal rivets bulging over a hemisphere. Each rivet
 * is drawn as a shaded disc with a directional specular highlight offset toward
 * the light, so the field reads as rounded studs catching one light source.
 * Rivets near the center sit on the dome apex (largest, brightest); toward the
 * rim they foreshorten and dim, selling the bulge.
 */
// scheme-mode: semantic — bg + per-rivet fg color with offset directional highlight
export const domeRivetField: PatternGenerator = {
  name: 'dome-rivet-field',
  displayName: 'Dome Rivet Field',
  description: 'Rivets over a dome with a directional highlight — domed studs catching one light, foreshortening to the rim',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const domeRadiusFrac = getParam(options, paramDefs, 'domeRadius');
    const rivetSizeFrac = getParam(options, paramDefs, 'rivetSize');
    const lightAngle = getParam(options, paramDefs, 'lightAngle');
    const highlight = getParam(options, paramDefs, 'highlight');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 6;
    const rows = Math.ceil(height / cell) + 6;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.sqrt(width * width + height * height) / 2;
    const domeR = Math.max(1, halfDiag * domeRadiusFrac);

    const lx = Math.cos(lightAngle);
    const ly = Math.sin(lightAngle);

    for (let row = -3; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        const gx = col * cell + ox;
        const gy = row * cell + oy;

        const dx = gx - cx;
        const dy = gy - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        // Clamp at the dome rim so the warp never blanks small canvases.
        const t = Math.min(1, dist / domeR);
        const angle = Math.asin(t);
        const z = Math.cos(angle); // 1 at apex → 0 at rim
        // Crowd rivets toward the rim (hemisphere projection).
        const proj = t > 0.0001 ? (Math.sin(angle) * domeR) / dist : 1;
        const sx = cx + dx * proj;
        const sy = cy + dy * proj;

        const colorIndex = Math.floor(rand() * fgColors.length);

        if (sx < -cell || sx > width + cell || sy < -cell || sy > height + cell) continue;

        const r = Math.max(0.6, cell * rivetSizeFrac * (0.4 + 0.6 * z));
        const base = fgColors[colorIndex % fgColors.length];

        // Rivet body — darker toward the rim where the dome tilts from the light.
        ctx.fillStyle = darken(base, (1 - z) * 0.45);
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();

        // Offset specular cap toward the light — the rounded directional highlight.
        const hx = sx - lx * r * 0.35;
        const hy = sy - ly * r * 0.35;
        ctx.fillStyle = lighten(base, highlight * (0.4 + 0.6 * z));
        ctx.beginPath();
        ctx.arc(hx, hy, r * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
