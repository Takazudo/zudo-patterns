import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 70,
    step: 1,
    defaultValue: 28,
  },
  {
    key: 'gap',
    label: 'Gap',
    type: 'slider',
    min: 0,
    max: 6,
    step: 0.5,
    defaultValue: 1,
  },
  // [hardcoded-const] Color mix thresholds were fixed (0.6 even cells, 0.7/0.3 odd cells).
  // Exposed as a single 0..1 slider: 0=mostly color1, 0.5=original mix, 1=mostly color2.
  {
    key: 'colorMix',
    label: 'Color Mix',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // [hardcoded-const] Row offset fraction was fixed at 0.5 (running bond / half-tile).
  // Exposed to allow varying the offset from 0 (no offset) to 1 (full tile offset).
  {
    key: 'rowOffset',
    label: 'Row Offset',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which three palette colors fill the tiles.
  colorOffsetParam(),
];

/**
 * Tile Offset — filled square-ish blocks arranged in offset rows with alternating
 * palette fills. Solid color blocks (no outline / grout lines). Distinct from
 * subway-tile (outlined) and brick-wall (wide bricks).
 */
// scheme-mode: semantic
export const tileOffset: PatternGenerator = {
  name: 'tile-offset',
  displayName: 'Tile Offset',
  description: 'Solid-filled square offset tiles with alternating 2-tone palette blocks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const gap = getParam(options, paramDefs, 'gap');
    const colorMix = getParam(options, paramDefs, 'colorMix');
    const rowOffset = getParam(options, paramDefs, 'rowOffset');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const size = Math.max(4, tileSize);
    const g = Math.max(0, gap);

    const color1 = fgColors[wrapIndex(colorOffset, fgColors.length)];
    const color2 = fgColors[wrapIndex(colorOffset + 1, fgColors.length)];
    const color3 = fgColors[wrapIndex(colorOffset + 2, fgColors.length)];

    const cols = Math.ceil(width / size) + 4;
    const rows = Math.ceil(height / size) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // Per-row fraction offset (running-bond) is added on top of the centered base origin.
    const { ox, oy } = centeredGridOrigin(width, height, size);

    // Consume rand() unconditionally
    const colorChoice: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) {
      colorChoice.push(rand());
    }

    for (let row = -2; row < rows; row++) {
      // Row offset (running-bond fraction — 0.5 = classic half-tile running bond)
      const offsetX = row % 2 === 0 ? 0 : size * rowOffset;
      const y = row * size + oy + g;

      for (let col = -2; col < cols; col++) {
        const x = col * size + offsetX + ox + g;

        if (x > width + size || y > height + size) continue;

        // Alternating solid fill pattern: 2-tone checkered + a third accent.
        // colorMix (0..1) biases the color1/2 split and the accent band size.
        // At default 0.5: even cells ~60% color1, odd cells ~30% color2, ~40% color1, ~30% color3.
        const idx = (row + 2) * (cols + 2) + (col + 2);
        const v = colorChoice[idx % colorChoice.length];
        // Remap colorMix so 0.5 yields the original 0.6/0.7/0.3 thresholds.
        // even threshold: 0.5 → 0.6 (scaled as 0.2 + colorMix * 0.8)
        const evenThreshold = 0.2 + colorMix * 0.8;
        // odd upper threshold: 0.5 → 0.7 (scaled as 0.3 + colorMix * 0.8)
        const oddUpperThreshold = 0.3 + colorMix * 0.8;
        // odd accent threshold: 0.5 → 0.3 (scaled as colorMix * 0.6)
        const oddAccentThreshold = colorMix * 0.6;
        let fillColor: string;
        if ((row + col) % 2 === 0) {
          fillColor = v > evenThreshold ? color1 : color2;
        } else {
          fillColor = v > oddUpperThreshold ? color2 : (v > oddAccentThreshold ? color1 : color3);
        }

        ctx.fillStyle = fillColor;
        ctx.fillRect(x, y, size - g * 2, size - g * 2);
      }
    }
  },
};
