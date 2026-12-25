import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Thread Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'gap',
    label: 'Thread Gap',
    type: 'slider',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 0.5,
  },
  // [hardcoded-const] Accent thread fraction was fixed at ~8% (threshold 0.92).
  // Exposed as a 0..1 fraction of warp/weft threads that use the third accent color.
  // At default 0.08: ~8% of threads are accented, matching the original look.
  {
    key: 'accentFraction',
    label: 'Accent Thread %',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.08,
    advanced: true,
  },
];

/**
 * Plain Weave — single-thread over/under checkerboard at fine granularity.
 * Each thread crossing alternates which direction is on top. Produces a tight
 * regular textile texture.
 * Distinct from basketweave (grouped N-strand bundles) by being single-thread
 * and finer-grained.
 */
// scheme-mode: semantic
export const weavePlain: PatternGenerator = {
  name: 'weave-plain',
  displayName: 'Plain Weave',
  description: 'Single-thread over/under plain weave textile pattern',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const gap = Math.max(0, getParam(options, paramDefs, 'gap'));
    const accentFraction = getParam(options, paramDefs, 'accentFraction');

    const threadSize = Math.max(3, tileSize);

    const color1 = fgColors[0];
    const color2 = fgColors[1 % fgColors.length];

    const cols = Math.ceil(width / threadSize) + 4;
    const rows = Math.ceil(height / threadSize) + 4;

    // Anchor grid about the canvas center so granularity (tileSize) scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, threadSize);

    // Consume rand() unconditionally — pre-generate per-thread color accent choices
    const warpAccent: number[] = [];
    for (let i = 0; i < cols + 4; i++) {
      warpAccent.push(rand());
    }
    const weftAccent: number[] = [];
    for (let i = 0; i < rows + 4; i++) {
      weftAccent.push(rand());
    }

    // Derived threshold: fraction → 1-based threshold (accentFraction=0.08 → threshold=0.92)
    const accentThreshold = 1 - accentFraction;

    // Pass 1: horizontal threads (weft) — fill full rows
    for (let row = -2; row < rows; row++) {
      const y = row * threadSize + oy;
      if (y > height + threadSize) continue;

      const rowIdx = row + 2;
      // Alternate base color per row; slight accent variation per thread
      const useAlt = row % 2 !== 0;
      const baseColor = useAlt ? color2 : color1;
      const accent = weftAccent[rowIdx % weftAccent.length];
      // Small fraction of threads use third fg color
      const weftColor = accent > accentThreshold ? (fgColors[2 % fgColors.length]) : baseColor;
      ctx.fillStyle = weftColor;
      ctx.fillRect(0, y + gap / 2, width, threadSize - gap);
    }

    // Pass 2: vertical threads (warp) — draw full column stripes
    for (let col = -2; col < cols; col++) {
      const x = col * threadSize + ox;
      if (x > width + threadSize) continue;

      const colIdx = col + 2;
      const useAlt = col % 2 !== 0;
      const baseColor = useAlt ? color1 : color2;
      const accent = warpAccent[colIdx % warpAccent.length];
      const warpColor = accent > accentThreshold ? (fgColors[2 % fgColors.length]) : baseColor;
      ctx.fillStyle = warpColor;
      ctx.fillRect(x + gap / 2, 0, threadSize - gap, height);
    }

    // Pass 3: repaint weft over warp at alternating crossings to create over/under
    for (let row = -2; row < rows; row++) {
      const y = row * threadSize + oy;
      if (y > height + threadSize) continue;

      const rowIdx = row + 2;
      const useAlt = row % 2 !== 0;
      const baseColor = useAlt ? color2 : color1;
      const accent = weftAccent[rowIdx % weftAccent.length];
      const weftColor = accent > accentThreshold ? (fgColors[2 % fgColors.length]) : baseColor;

      for (let col = -2; col < cols; col++) {
        const x = col * threadSize + ox;
        if (x > width + threadSize) continue;

        // Checkerboard: paint weft on top at every other crossing (over/under)
        if ((row + col) % 2 === 0) {
          ctx.fillStyle = weftColor;
          ctx.fillRect(x + gap / 2, y + gap / 2, threadSize - gap, threadSize - gap);
        }
      }
    }
  },
};
