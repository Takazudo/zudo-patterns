import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileCount',
    label: 'Tile Count',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 5,
  },
  {
    // Number of concentric petals per medallion (the foliate damask motif lobes).
    type: 'slider',
    key: 'petals',
    label: 'Petal Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    // Radius of the central medallion relative to the tile (rest is the ground weave).
    type: 'slider',
    key: 'motifScale',
    label: 'Motif Scale',
    min: 0.3,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.62,
  },
  granularityParam(),
];

/**
 * Damask weave — the reversible figured-jacquard look: a tiled foliate medallion
 * (a rosette of petals around a center boss) sitting on a contrasting satin
 * ground, with the motif and ground reading as the two faces of a damask cloth.
 */
// scheme-mode: semantic — bg + tiled damask medallions on satin ground from fg pool
export const damaskMedallionWeave: PatternGenerator = {
  name: 'damask-medallion-weave',
  displayName: 'Damask Medallion Weave',
  description: 'Tiled foliate damask medallions on a contrasting satin ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const tileCount = Math.max(1, Math.round(getParam(options, paramDefs, 'tileCount')));
    const petals = Math.max(3, Math.round(getParam(options, paramDefs, 'petals')));
    const motifScale = getParam(options, paramDefs, 'motifScale');
    const granularity = getParam(options, paramDefs, 'granularity');

    const tile = Math.max(width, height) / tileCount / granularity;

    const groundColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const motifColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const accentColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    const motifR = (tile / 2) * motifScale;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tile + ox;
        const y = row * tile + oy;
        if (x < -tile || x > width + tile || y < -tile || y > height + tile) continue;

        // Satin ground square (offset rows swap ground/motif tones for the damask sheen).
        const flip = (col + row) % 2 === 0;
        ctx.fillStyle = flip ? groundColor : motifColor;
        ctx.fillRect(x, y, tile, tile);

        const cxp = x + tile / 2;
        const cyp = y + tile / 2;

        // Foliate medallion: a rosette of petal ellipses around the center.
        ctx.fillStyle = flip ? motifColor : groundColor;
        for (let p = 0; p < petals; p++) {
          const a = (p / petals) * Math.PI * 2;
          const px = cxp + Math.cos(a) * motifR * 0.55;
          const py = cyp + Math.sin(a) * motifR * 0.55;
          ctx.beginPath();
          ctx.ellipse(px, py, motifR * 0.4, motifR * 0.18, a, 0, Math.PI * 2);
          ctx.fill();
        }

        // Center boss.
        ctx.fillStyle = accentColor;
        ctx.beginPath();
        ctx.arc(cxp, cyp, Math.max(1, motifR * 0.22), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
