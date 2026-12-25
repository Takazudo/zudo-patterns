import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // B-type granularity: scales the stack footprint (higher = larger / fewer stacks).
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Stacks across the larger canvas axis.
  { type: 'slider', key: 'stackCols', label: 'Stack Columns', min: 1, max: 7, step: 1, defaultValue: 3 },
  // Number of cards in each cascading pile.
  { type: 'slider', key: 'cardCount', label: 'Cards Per Stack', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Per-card diagonal offset as a fraction of card size — the cascade step.
  { type: 'slider', key: 'offsetStep', label: 'Cascade Offset', min: 0.04, max: 0.3, step: 0.01, defaultValue: 0.14 },
  // How much each card below the top darkens — the recession depth cue.
  { type: 'slider', key: 'depthDarken', label: 'Depth Darken', min: 0, max: 0.8, step: 0.05, defaultValue: 0.45 },
];

/**
 * Card Stack Cascade — a grid of cascading card piles. Each cell holds a stack
 * of rounded cards offset by a constant diagonal step; the bottom (far) cards
 * sit back-and-down and darken, the top card is brightest and frontmost, so
 * each pile reads as a fanned stack receding into the page. Drawn back-to-front
 * (painter's order) with a soft drop shadow under each card.
 */
// scheme-mode: semantic — bg + per-stack card color, darkened per depth level
export const cardStackCascade: PatternGenerator = {
  name: 'card-stack-cascade',
  displayName: 'Card Stack Cascade',
  description: 'A grid of offset card piles cascading back into the page, each card stepping down and darkening with depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const stackCols = Math.max(1, Math.round(getParam(options, paramDefs, 'stackCols')));
    const cardCount = Math.max(3, Math.round(getParam(options, paramDefs, 'cardCount')));
    const offsetStep = getParam(options, paramDefs, 'offsetStep');
    const depthDarken = getParam(options, paramDefs, 'depthDarken');

    const cell = (Math.max(width, height) / stackCols) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const colorBase = Math.floor(rand() * fgColors.length);
    const cardW = cell * 0.58;
    const cardH = cardW * 0.7;
    // Total cascade travel; card body is anchored so the whole pile is centered.
    const step = cardW * offsetStep;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const jitter = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const baseColor = fgColors[wrapIndex(colorBase + col - row + jitter, fgColors.length)];

        // Center the cascade travel about the cell center.
        const travel = step * (cardCount - 1);
        const startX = cx - cardW / 2 + travel / 2;
        const startY = cy - cardH / 2 + travel / 2;

        // Back-to-front: far cards (high index) first, brightest top card last.
        for (let i = cardCount - 1; i >= 0; i--) {
          const t = i / Math.max(1, cardCount - 1);
          const x = startX - i * step;
          const y = startY - i * step;
          // Soft drop shadow (a heavily darkened palette color) lifts each card
          // off the one behind it — no hardcoded hex.
          ctx.fillStyle = withAlpha(darken(baseColor, 0.85), 0.22);
          ctx.fillRect(x + step * 0.5, y + step * 0.5, cardW, cardH);
          ctx.fillStyle = darken(baseColor, depthDarken * t);
          ctx.fillRect(x, y, cardW, cardH);
        }
      }
    }
  },
};
