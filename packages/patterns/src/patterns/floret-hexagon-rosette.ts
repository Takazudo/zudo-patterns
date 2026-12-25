import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hexSize',
    label: 'Hex Size',
    min: 20,
    max: 110,
    step: 1,
    defaultValue: 50,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Edge Width',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1,
  },
  {
    // Twist of each floret's 6 rhombi about the hex center — pinwheel spin.
    type: 'slider',
    key: 'twist',
    label: 'Floret Twist',
    min: -0.4,
    max: 0.4,
    step: 0.01,
    defaultValue: 0,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Floret pentagonal / hexagon rosette — the floret tiling: each regular hexagon
 * is split into six congruent pentagons radiating pinwheel-style from the center,
 * tiled on a hexagonal lattice. Reads as a field of six-petal rosettes.
 */
// scheme-mode: semantic
export const floretHexagonRosette: PatternGenerator = {
  name: 'floret-hexagon-rosette',
  displayName: 'Floret Hexagon Rosette',
  description: 'Hexagons split into six pinwheel pentagons — floret tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const hexSize = getParam(options, paramDefs, 'hexSize') / granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const twist = getParam(options, paramDefs, 'twist');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const hw = hexSize * Math.sqrt(3) / 2;
    const vStep = hexSize * 1.5;
    const cols = Math.ceil(width / hw) + 4;
    const rows = Math.ceil(height / vStep) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hw + (row % 2) * hw * 0.5;
        const cy = row * vStep;
        if (cx < -hexSize || cx > width + hexSize || cy < -hexSize || cy > height + hexSize) {
          rand();
          continue;
        }
        const pick = Math.floor(rand() * fgColors.length);
        // Hex corner points.
        const corners: [number, number][] = [];
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          corners.push([cx + hexSize * Math.cos(a), cy + hexSize * Math.sin(a)]);
        }
        // Edge midpoints, twisted.
        const mids: [number, number][] = [];
        for (let i = 0; i < 6; i++) {
          const [x1, y1] = corners[i];
          const [x2, y2] = corners[(i + 1) % 6];
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2;
          // Apply twist around center.
          const dx = mx - cx, dy = my - cy;
          const tx = cx + dx * Math.cos(twist) - dy * Math.sin(twist);
          const ty = cy + dx * Math.sin(twist) + dy * Math.cos(twist);
          mids.push([tx, ty]);
        }
        // Six pentagons: center, edge-mid[i], corner[i+1], next-edge-mid[i+1], back to center area.
        for (let i = 0; i < 6; i++) {
          const [cmx, cmy] = mids[i];
          const [cornX, cornY] = corners[(i + 1) % 6];
          const [nmx, nmy] = mids[(i + 1) % 6];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cmx, cmy);
          ctx.lineTo(cornX, cornY);
          ctx.lineTo(nmx, nmy);
          ctx.closePath();
          ctx.fillStyle = fgColors[(pick + colorOffset + i) % fgColors.length];
          ctx.fill();
          if (lineWidth > 0) {
            ctx.strokeStyle = fgColors[(pick + colorOffset + 6) % fgColors.length];
            ctx.stroke();
          }
        }
      }
    }
  },
};
