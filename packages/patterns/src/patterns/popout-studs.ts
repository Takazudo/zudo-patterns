import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam, reliefShadow } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 4, max: 28, step: 1, defaultValue: 12 },
  // Lift jitter: spread of per-stud pop-out heights. Higher = more varied rivet
  // relief across the plate, with taller studs throwing longer shadows.
  { type: 'slider', key: 'liftJitter', label: 'Lift Jitter', min: 0, max: 0.4, step: 0.01, defaultValue: 0.2 },
  // Stud size: stud diameter as a fraction of the cell.
  { type: 'slider', key: 'studSize', label: 'Stud Size', min: 0.3, max: 0.9, step: 0.02, defaultValue: 0.6 },
  // Highlight: top-light glint strength on each popped-out stud.
  { type: 'slider', key: 'highlight', label: 'Highlight', min: 0, max: 0.6, step: 0.05, defaultValue: 0.3, advanced: true },
  // Shadow softness: base alpha of the contact shadow under each stud.
  { type: 'slider', key: 'shadowSoftness', label: 'Shadow Softness', min: 0.05, max: 0.6, step: 0.01, defaultValue: 0.34, advanced: true },
  granularityParam(),
];

/**
 * Pop-out Studs — a plate of circular studs/rivets popping out of the surface.
 * Each stud pops to its own height (per-stud depth jitter); the taller it pops
 * the further its offset contact shadow falls and the brighter its top glint.
 * Per cell the shadow disc is drawn first, then the stud with a lighten() glint
 * on top, selling rivets standing proud of the background plate.
 */
// scheme-mode: semantic — bg + popped circular studs from fg pool, shadow via withAlpha
export const popoutStuds: PatternGenerator = {
  name: 'popout-studs',
  displayName: 'Pop-out Studs',
  description: 'A plate of circular studs popping out of the surface, each at its own height with an offset contact shadow and a top-light glint',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const liftJitter = getParam(options, paramDefs, 'liftJitter');
    const studSize = getParam(options, paramDefs, 'studSize');
    const highlight = getParam(options, paramDefs, 'highlight');
    const shadowSoftness = getParam(options, paramDefs, 'shadowSoftness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const radius = (cell * studSize) / 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Per-stud depth jitter — consumed UNCONDITIONALLY. Drives pop-out height.
        const lift = rand() * liftJitter;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        // Taller pop = bigger shadow gap (offset) + softer (fainter) shadow.
        const offset = cell * (0.04 + lift);
        const shadowAlpha = shadowSoftness * (1 - lift * 1.1);

        // Contact shadow disc first (cast down-right), then the stud pops on top.
        // reliefShadow keeps a minimum delta from bg so the shadow reads on dark schemes.
        ctx.fillStyle = reliefShadow(bg, Math.max(0.04, shadowAlpha));
        ctx.beginPath();
        ctx.arc(cx + offset, cy + offset, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        // Top-light glint offset toward upper-left — sells a rounded, raised cap.
        ctx.fillStyle = lighten(color, highlight);
        ctx.beginPath();
        ctx.arc(cx - radius * 0.3, cy - radius * 0.3, radius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
