import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // maxDepth: recursion-depth count whose key misses the needle list → heuristic
  // 'stepped'. Pin 'structural' for parity with penrose 'subdivisions' (re-seeds layout).
  { type: 'slider', key: 'maxDepth', label: 'Max Depth', min: 2, max: 8, step: 1, defaultValue: 5, modulationProfile: 'structural' },
  { type: 'slider', key: 'splitChance', label: 'Split Chance', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  // A-type granularity (no granularity:true flag); dimension key misses the
  // needle list, integer step → heuristic 'stepped'.
  { type: 'slider', key: 'minSize', label: 'Min Size (Granularity)', min: 6, max: 40, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'borderWidth', label: 'Border Width', min: 0, max: 8, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'fillChance', label: 'Fill Chance', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  // [hardcoded-const] Border color darken amount (darken(shuffled[0], borderDarkness)) (pgen#2460).
  { type: 'slider', key: 'borderDarkness', label: 'Border Darkness', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.4, advanced: true },
  // [hardcoded-const] Longer-axis split bias threshold (0.75 → splitBias, 1-splitBias = 0.25) (pgen#2460).
  { type: 'slider', key: 'splitBias', label: 'Split Bias', min: 0.5, max: 1.0, step: 0.05, defaultValue: 0.75, advanced: true },
];

/**
 * Mondrian-style recursive subdivision. The canvas rectangle is recursively
 * split along a random axis at a random ratio down to a minimum cell size or
 * depth cap; each leaf rectangle is either filled with a palette colour or
 * left as background, then outlined with a heavy border.
 */
// scheme-mode: semantic — bg for unfilled leaves + block fills from fg pool, dark borders
export const recursiveSubdivision: PatternGenerator = {
  name: 'recursive-subdivision',
  displayName: 'Recursive Subdivision',
  description: 'Mondrian-style recursive rectangle splits with palette fills and borders',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const splitChance = getParam(options, paramDefs, 'splitChance');
    // Granularity control: smaller min size yields smaller, denser cells.
    const minSize = Math.max(4, getParam(options, paramDefs, 'minSize'));
    const borderWidth = getParam(options, paramDefs, 'borderWidth');
    const fillChance = getParam(options, paramDefs, 'fillChance');

    const shuffled = shuffleArray(fgColors, rand);
    const borderDarkness = getParam(options, paramDefs, 'borderDarkness');
    const splitBias = getParam(options, paramDefs, 'splitBias');
    const borderColor = darken(shuffled[0], borderDarkness);

    subdivide(ctx, 0, 0, width, height, 0, {
      maxDepth,
      splitChance,
      minSize,
      borderWidth,
      fillChance,
      splitBias,
      colors: shuffled,
      bg,
      borderColor,
      rand,
    });
  },
};

interface SubdivideCfg {
  maxDepth: number;
  splitChance: number;
  minSize: number;
  borderWidth: number;
  fillChance: number;
  splitBias: number;
  colors: string[];
  bg: string;
  borderColor: string;
  rand: () => number;
}

function subdivide(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  depth: number,
  cfg: SubdivideCfg,
): void {
  const { rand } = cfg;
  // Consume the split-decision draw unconditionally.
  const roll = rand();
  const canSplit = depth < cfg.maxDepth && w > cfg.minSize && h > cfg.minSize;

  if (canSplit && roll < cfg.splitChance) {
    // Prefer splitting the longer axis to keep cells from going too thin.
    const axisRoll = rand();
    const splitVertical = w > h ? axisRoll < cfg.splitBias : axisRoll < (1 - cfg.splitBias);
    const ratio = 0.3 + rand() * 0.4; // 0.3..0.7

    if (splitVertical) {
      const cut = Math.round(w * ratio);
      subdivide(ctx, x, y, cut, h, depth + 1, cfg);
      subdivide(ctx, x + cut, y, w - cut, h, depth + 1, cfg);
    } else {
      const cut = Math.round(h * ratio);
      subdivide(ctx, x, y, w, cut, depth + 1, cfg);
      subdivide(ctx, x, y + cut, w, h - cut, depth + 1, cfg);
    }
    return;
  }

  // Leaf cell — consume fill draws unconditionally.
  const fillRoll = rand();
  const colorIdx = Math.floor(rand() * cfg.colors.length);
  const fill = fillRoll < cfg.fillChance ? cfg.colors[colorIdx] : cfg.bg;

  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);

  if (cfg.borderWidth > 0) {
    ctx.strokeStyle = cfg.borderColor;
    ctx.lineWidth = cfg.borderWidth;
    ctx.strokeRect(x + cfg.borderWidth / 2, y + cfg.borderWidth / 2, w - cfg.borderWidth, h - cfg.borderWidth);
  }
}
