import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileSize',
    label: 'Tile Size',
    min: 16,
    max: 90,
    step: 1,
    defaultValue: 38,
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
    // Probability a cell renders the 45° rhombus vs the square — biases the mix.
    type: 'slider',
    key: 'rhombusBias',
    label: 'Rhombus Bias',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Ammann–Beenker rhombi — the eightfold (octagonal) aperiodic tiling built from
 * squares and 45° rhombi. Rendered as a deterministic grid mix of the two
 * prototiles at octagonal orientations to evoke the Ammann–Beenker look.
 */
// scheme-mode: semantic
export const ammannBeenkerRhombi: PatternGenerator = {
  name: 'ammann-beenker-rhombi',
  displayName: 'Ammann–Beenker Rhombi',
  description: 'Eightfold square-and-rhombus aperiodic tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = getParam(options, paramDefs, 'tileSize') / granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const rhombusBias = getParam(options, paramDefs, 'rhombusBias');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;
    const s = tileSize * 0.5;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tileSize + (row % 2) * s * 0.7;
        const cy = row * tileSize * 0.85;
        const choose = rand();
        const pick = Math.floor(rand() * fgColors.length);
        if (cx < -tileSize || cx > width + tileSize || cy < -tileSize || cy > height + tileSize) {
          continue;
        }
        const color = fgColors[(pick + colorOffset) % fgColors.length];
        ctx.fillStyle = color;
        ctx.beginPath();
        if (choose < rhombusBias) {
          // 45° rhombus (acute angle = 45deg) at octagonal orientation.
          const a = Math.PI / 4;
          ctx.moveTo(cx, cy - s);
          ctx.lineTo(cx + s * Math.cos(a), cy - s * Math.sin(a));
          ctx.lineTo(cx, cy + s);
          ctx.lineTo(cx - s * Math.cos(a), cy + s * Math.sin(a));
        } else {
          // Square rotated 22.5° to sit on the eightfold star.
          const a = Math.PI / 8;
          for (let k = 0; k < 4; k++) {
            const ang = a + (k * Math.PI) / 2;
            const px = cx + s * Math.cos(ang);
            const py = cy + s * Math.sin(ang);
            if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
        }
        ctx.closePath();
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + 1) % fgColors.length];
          ctx.stroke();
        }
      }
    }
  },
};
