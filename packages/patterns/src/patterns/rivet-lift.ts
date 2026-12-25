import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam, reliefShadow } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 6, max: 40, step: 1, defaultValue: 18 },
  // Lift jitter: spread of per-rivet bump heights. Higher = a more uneven field
  // of bumps, the proudest rivets casting the longest little shadows.
  { type: 'slider', key: 'liftJitter', label: 'Lift Jitter', min: 0, max: 0.5, step: 0.01, defaultValue: 0.26 },
  // Rivet size: bump diameter as a fraction of the cell.
  { type: 'slider', key: 'rivetSize', label: 'Rivet Size', min: 0.2, max: 0.7, step: 0.02, defaultValue: 0.42 },
  // Relief: strength of the bright crown / dark base that domes each rivet.
  { type: 'slider', key: 'relief', label: 'Relief', min: 0, max: 0.6, step: 0.05, defaultValue: 0.35, advanced: true },
  // Shadow softness: base alpha of the small contact shadow under each rivet.
  { type: 'slider', key: 'shadowSoftness', label: 'Shadow Softness', min: 0.05, max: 0.6, step: 0.01, defaultValue: 0.36, advanced: true },
  granularityParam(),
];

/**
 * Rivet Lift — a dense field of small rivets / bumps in lifted relief. Each
 * rivet bumps out to its own height (per-rivet depth jitter); the prouder it
 * sits the further its tiny offset shadow falls. A bright crown plus a dark
 * base ring domes each bump. Per cell the contact shadow is drawn first, then
 * the rivet body, base ring and crown highlight, selling bumps standing proud
 * of the background plane.
 */
// scheme-mode: semantic — bg + small domed rivets from fg pool, shadow via withAlpha
export const rivetLift: PatternGenerator = {
  name: 'rivet-lift',
  displayName: 'Rivet Lift',
  description: 'A dense field of small rivets bumping out of the surface in lifted relief, each domed with a crown highlight over a tiny offset shadow',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const liftJitter = getParam(options, paramDefs, 'liftJitter');
    const rivetSize = getParam(options, paramDefs, 'rivetSize');
    const relief = getParam(options, paramDefs, 'relief');
    const shadowSoftness = getParam(options, paramDefs, 'shadowSoftness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const radius = (cell * rivetSize) / 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Per-rivet depth jitter — consumed UNCONDITIONALLY. Drives bump height.
        const lift = rand() * liftJitter;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        // Prouder bump = bigger shadow gap + fainter shadow.
        const offset = cell * (0.03 + lift * 0.6);
        const shadowAlpha = shadowSoftness * (1 - lift * 0.9);

        // Tiny contact shadow first (cast down-right).
        // reliefShadow keeps a minimum delta from bg so the shadow reads on dark schemes.
        ctx.fillStyle = reliefShadow(bg, Math.max(0.05, shadowAlpha));
        ctx.beginPath();
        ctx.arc(cx + offset, cy + offset, radius, 0, Math.PI * 2);
        ctx.fill();

        // Dark base ring, body, then a bright crown offset toward upper-left.
        ctx.fillStyle = darken(color, 1 - relief * 0.6);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.82, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = lighten(color, relief);
        ctx.beginPath();
        ctx.arc(cx - radius * 0.25, cy - radius * 0.25, radius * 0.38, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
