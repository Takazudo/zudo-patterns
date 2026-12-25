import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import {
  setupPatternRender,
  centeredGridOrigin,
  granularityParam,
  reliefShadow,
  reliefEdgeHighlight,
} from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 3, max: 18, step: 1, defaultValue: 7 },
  // Lift jitter: spread of per-card hover heights. Higher = more dramatic depth
  // variation, with the highest cards casting the longest, softest shadows.
  { type: 'slider', key: 'liftJitter', label: 'Lift Jitter', min: 0, max: 0.4, step: 0.01, defaultValue: 0.24 },
  // Card gap: empty channel between hovering cards as a fraction of the cell.
  { type: 'slider', key: 'cardGap', label: 'Card Gap', min: 0.08, max: 0.5, step: 0.01, defaultValue: 0.22 },
  // Corner radius: card rounding as a fraction of the card size.
  { type: 'slider', key: 'cornerRadius', label: 'Corner Radius', min: 0, max: 0.45, step: 0.01, defaultValue: 0.18, advanced: true },
  // Shadow softness: base alpha of the parallax drop shadow under each card.
  { type: 'slider', key: 'shadowSoftness', label: 'Shadow Softness', min: 0.05, max: 0.6, step: 0.01, defaultValue: 0.32, advanced: true },
  granularityParam(),
];

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
  ctx.fill();
}

/**
 * Strokes the lit (top + left) edges of a rounded card as a highlight rim —
 * the light-side lift cue for the dark-scheme fix (pgen#3127). Traces from the
 * bottom-left corner up the left edge, around the top-left corner, across the
 * top edge, to the top-right corner.
 */
function strokeTopLeftEdge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.lineTo(x + w - rad, y);
  ctx.stroke();
}

/**
 * Hover Cards — a grid of rounded cards hovering above the surface at varied
 * heights. Per-card depth jitter sets each card's float height; the higher it
 * hovers the further and softer its parallax drop shadow falls. Per cell the
 * soft shadow is laid down first, then the rounded card on top, selling the
 * sense of cards lifted off the background plane.
 */
// scheme-mode: semantic — bg + rounded hovering cards from fg pool, shadow via withAlpha
export const hoverCards: PatternGenerator = {
  name: 'hover-cards',
  displayName: 'Hover Cards',
  description: 'Rounded cards hovering above the surface at varied heights, each with a soft offset drop shadow that grows with its float',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const liftJitter = getParam(options, paramDefs, 'liftJitter');
    const cardGap = getParam(options, paramDefs, 'cardGap');
    const cornerRadius = getParam(options, paramDefs, 'cornerRadius');
    const shadowSoftness = getParam(options, paramDefs, 'shadowSoftness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cardSize = cell * (1 - cardGap);
    const inset = (cell - cardSize) / 2;
    const radius = cardSize * cornerRadius;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Near-identical per-cell shadow-lift loop to floating-tiles.ts; kept separate (rounded vs square) to avoid output drift.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        // Per-card depth jitter — consumed UNCONDITIONALLY. Drives hover height.
        const lift = rand() * liftJitter;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Higher hover = bigger shadow gap. Render shadow in two stacked passes
        // (outer + inner) so the higher cards read as a softer, spread cast.
        const offset = cell * (0.05 + lift);
        const baseAlpha = shadowSoftness * (0.6 + lift);

        // Two stacked shadow passes; reliefShadow holds a minimum delta from bg
        // so the parallax cast stays visible on dark schemes.
        ctx.fillStyle = reliefShadow(bg, Math.max(0.03, baseAlpha * 0.5));
        roundedRect(ctx, x + inset + offset, y + inset + offset * 1.4, cardSize, cardSize, radius);
        ctx.fillStyle = reliefShadow(bg, Math.max(0.04, baseAlpha));
        roundedRect(ctx, x + inset + offset * 0.6, y + inset + offset * 0.8, cardSize, cardSize, radius);

        const color = fgColors[colorIdx % fgColors.length];
        ctx.fillStyle = color;
        roundedRect(ctx, x + inset, y + inset, cardSize, cardSize, radius);

        // Top/left edge highlight rim — the light-side lift cue; brighter on
        // higher-hovering cards.
        ctx.strokeStyle = reliefEdgeHighlight(color, 0.45 + lift, 0.6);
        ctx.lineWidth = Math.max(1, cardSize * 0.045);
        strokeTopLeftEdge(ctx, x + inset, y + inset, cardSize, cardSize, radius);
      }
    }
  },
};
