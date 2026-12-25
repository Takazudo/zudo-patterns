import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Medallion Petals',
    min: 4,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
];

// scheme-mode: indexed
export const talaveraTile: PatternGenerator = {
  name: 'talavera-tile',
  displayName: 'Talavera Tile Grid',
  description:
    'Hand-painted Mexican Talavera tiles, each square framed by a border and filled with a symmetric floral or star medallion in bold majolica glaze colors.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const petals = Math.round(getParam(options, paramDefs, 'petals'));

    const tileSize = Math.max(16, (Math.max(width, height) / 3) / granularity);
    const border = Math.max(2, tileSize * 0.1);

    const { ox, oy } = centeredGridOrigin(width, height, tileSize);
    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tileSize + ox;
        const y = row * tileSize + oy;
        const cx = x + tileSize / 2;
        const cy = y + tileSize / 2;

        if (x < -tileSize * 2 || x > width + tileSize * 2) continue;
        if (y < -tileSize * 2 || y > height + tileSize * 2) continue;

        // Color by tile position index
        const tileIdx = ((row * 17 + col * 7) + Math.floor(rand() * fgColors.length)) & 0xFFFF;

        // Tile background
        ctx.fillStyle = pick(tileIdx);
        ctx.fillRect(x, y, tileSize, tileSize);

        // Border frame (contrasting color)
        const frameColor = pick(tileIdx + 1);
        ctx.strokeStyle = frameColor;
        ctx.lineWidth = Math.max(1, border * 0.7);
        ctx.strokeRect(x + border * 0.5, y + border * 0.5, tileSize - border, tileSize - border);

        // Inner border line
        ctx.strokeStyle = pick(tileIdx + 2);
        ctx.lineWidth = Math.max(0.5, border * 0.3);
        ctx.strokeRect(x + border * 1.4, y + border * 1.4, tileSize - border * 2.8, tileSize - border * 2.8);

        // Central medallion — 4-fold symmetric floral star
        const R = tileSize * 0.32;
        const medallionColor = pick(tileIdx + 3);
        const accentColor = pick(tileIdx + 4);

        // Petals (4-fold symmetry by repeating at 90-degree steps)
        for (let sym = 0; sym < 4; sym++) {
          for (let p = 0; p < petals; p++) {
            const angle = (sym / 4 + p / (petals * 4)) * Math.PI * 2;
            const px = cx + Math.cos(angle) * R;
            const py = cy + Math.sin(angle) * R;
            const cpX = cx + Math.cos(angle - 0.3) * R * 0.55;
            const cpY = cy + Math.sin(angle - 0.3) * R * 0.55;

            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.quadraticCurveTo(cpX, cpY, px, py);
            ctx.fillStyle = p % 2 === 0 ? medallionColor : accentColor;
            ctx.fill();
            ctx.strokeStyle = frameColor;
            ctx.lineWidth = Math.max(0.5, border * 0.25);
            ctx.stroke();
          }
        }

        // Center dot
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1.5, R * 0.15), 0, Math.PI * 2);
        ctx.fillStyle = pick(tileIdx + 5);
        ctx.fill();
      }
    }
  },
};
