import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 3,
    modulationProfile: 'structural',
  },
  {
    key: 'tilesPerSide',
    label: 'Tiles Per Side',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'gap',
    label: 'Cell Gap',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.05,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 5;

// scheme-mode: indexed — depth chooses fg color band per surviving cell
export const sierpinskiCarpetLattice: PatternGenerator = {
  name: 'sierpinski-carpet-lattice',
  displayName: 'Sierpinski Carpet Lattice',
  description: 'A lattice of Sierpinski carpets — recursively punched 3×3 squares forming a fractal grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const gap = getParam(options, paramDefs, 'gap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      1,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );

    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    const margin = Math.min(tileW, tileH) * 0.04;
    const colorBase = Math.floor(colorStart);

    const drawCarpet = (
      x: number,
      y: number,
      w: number,
      h: number,
      level: number,
      tileIdx: number,
    ): void => {
      if (level === 0) {
        const g = Math.min(w, h) * gap;
        ctx.fillStyle = fgColors[(colorBase + depth - level + tileIdx) % fgColors.length];
        ctx.fillRect(x + g, y + g, Math.max(0.5, w - 2 * g), Math.max(0.5, h - 2 * g));
        return;
      }
      const cw = w / 3;
      const ch = h / 3;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          // The center 3×3 cell is punched out (the carpet hole).
          if (r === 1 && c === 1) continue;
          drawCarpet(x + c * cw, y + r * ch, cw, ch, level - 1, tileIdx);
        }
      }
    };

    let tileIdx = 0;
    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        drawCarpet(
          tx * tileW + margin,
          ty * tileH + margin,
          tileW - 2 * margin,
          tileH - 2 * margin,
          depth,
          tileIdx,
        );
        tileIdx++;
      }
    }
  },
};
