import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, rgbToHex, darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    // Pattern Granularity Refactor (pgen#2101 A-type): backing slider relabelled as the
    // granularity control. Spec table says paramKey="size" but the real key is
    // "cellSize" — flagged to pgen#2117. No granularity:true flag (stays seed-randomized).
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'jitter',
    label: 'Jitter',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.2,
  },
  {
    key: 'groutWidth',
    label: 'Grout Width',
    type: 'slider',
    min: 0.02,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.06,
  },
  // groutDarkness: how dark the grout color is (formerly hardcoded darken(bg, 0.4)). (pgen#2462)
  { key: 'groutDarkness', label: 'Grout Darkness', type: 'slider', min: 0, max: 0.8, step: 0.05, defaultValue: 0.4, advanced: true },
  // chipDensity: glaze chip density per pixel (formerly hardcoded 0.00003). (pgen#2462)
  { key: 'chipDensity', label: 'Chip Density', type: 'slider', min: 0, max: 0.0001, step: 0.000005, defaultValue: 0.00003, advanced: true },
  // ceramicVariation: per-tile brightness variation amplitude (formerly hardcoded 0.2). (pgen#2462)
  { key: 'ceramicVariation', label: 'Ceramic Variation', type: 'slider', min: 0, max: 0.5, step: 0.05, defaultValue: 0.2, advanced: true },
  // noiseMod: noise modulation strength on tile color (formerly hardcoded 0.08). (pgen#2462)
  { key: 'noiseMod', label: 'Noise Modulation', type: 'slider', min: 0, max: 0.3, step: 0.01, defaultValue: 0.08, advanced: true },
];

/**
 * Zellige pattern — Moroccan mosaic tiles with irregular polygonal shapes,
 * visible grout lines, and subtle color variation simulating glazed ceramic.
 */
// scheme-mode: semantic — bg + zellige tile colors from fg pool
export const zellige: PatternGenerator = {
  name: 'zellige',
  displayName: 'Zellige',
  description: 'Moroccan mosaic tiles with hand-cut irregular shapes and glazed ceramic finish',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const bg = getRole(colorScheme, 'bg');
    const fgColors = shuffleArray(colorScheme.palette.slice(1), rand);
    const noise = createNoise2D(rand);

    // Grout color — dark version of background; groutDarkness controls darken factor (formerly hardcoded 0.4). (pgen#2462)
    const groutDarkness = getParam(options, paramDefs, 'groutDarkness');
    const groutColor = darken(bg, groutDarkness);

    // Fill with grout color (visible between tiles)
    ctx.fillStyle = groutColor;
    ctx.fillRect(0, 0, width, height);

    // Grid sizing — cellSize is the granularity control (pgen#2101).
    // Formerly: cellSize = max(w,h)/cellSizeDivisor/zoom. Zoom dropped: at zoom=1
    // this is byte-identical. The backing slider was relabelled "Cell Size
    // (Granularity)" (see paramDefs above).
    const cellSizeDivisor = getParam(options, paramDefs, 'cellSize');
    const cellSize = Math.max(width, height) / cellSizeDivisor;
    const groutWidthFactor = getParam(options, paramDefs, 'groutWidth');
    const groutWidth = Math.max(1.5, cellSize * groutWidthFactor);

    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;

    // Center the grid origin so granularity scales about the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Generate jittered grid points
    const jitterFactor = getParam(options, paramDefs, 'jitter');
    const jitter = cellSize * jitterFactor;
    const points: { x: number; y: number }[][] = [];

    for (let row = -1; row <= rows + 1; row++) {
      points[row + 1] = [];
      for (let col = -1; col <= cols + 1; col++) {
        points[row + 1][col + 1] = {
          x: col * cellSize + ox + (rand() - 0.5) * jitter,
          y: row * cellSize + oy + (rand() - 0.5) * jitter,
        };
      }
    }

    // Draw tiles as irregular quadrilaterals from the jittered grid
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const tl = points[row][col];
        const tr = points[row][col + 1];
        const br = points[row + 1][col + 1];
        const bl = points[row + 1][col];

        if (!tl || !tr || !br || !bl) continue;

        // Pick a tile color from palette
        const colorIdx = Math.floor(rand() * fgColors.length);
        const baseColor = fgColors[colorIdx];

        // Subtle per-tile color variation for glazed ceramic feel.
        // ceramicVariation controls amplitude (formerly hardcoded 0.2). (pgen#2462)
        const ceramicVariation = getParam(options, paramDefs, 'ceramicVariation');
        const [r, g, b] = hexToRgb(baseColor);
        const variation = (1 - ceramicVariation / 2) + rand() * ceramicVariation;
        const noiseVal = noise(
          (tl.x + tr.x) * 0.01,
          (tl.y + bl.y) * 0.01,
        );
        // noiseMod controls noise modulation strength (formerly hardcoded 0.08). (pgen#2462)
        const noiseModStrength = getParam(options, paramDefs, 'noiseMod');
        const noiseMod = 1 + noiseVal * noiseModStrength;
        const tileColor = rgbToHex(
          r * variation * noiseMod,
          g * variation * noiseMod,
          b * variation * noiseMod,
        );

        // Inset the tile slightly to show grout
        const insetFactor = groutWidth / cellSize;
        const cx = (tl.x + tr.x + br.x + bl.x) / 4;
        const cy = (tl.y + tr.y + br.y + bl.y) / 4;

        const inset = (p: { x: number; y: number }) => ({
          x: p.x + (cx - p.x) * insetFactor,
          y: p.y + (cy - p.y) * insetFactor,
        });

        const itl = inset(tl);
        const itr = inset(tr);
        const ibr = inset(br);
        const ibl = inset(bl);

        // Draw tile
        ctx.beginPath();
        ctx.moveTo(itl.x, itl.y);
        ctx.lineTo(itr.x, itr.y);
        ctx.lineTo(ibr.x, ibr.y);
        ctx.lineTo(ibl.x, ibl.y);
        ctx.closePath();
        ctx.fillStyle = tileColor;
        ctx.fill();

        // Glaze highlight — subtle light reflection on upper portion
        const gradient = ctx.createLinearGradient(
          cx, itl.y,
          cx, ibr.y,
        );
        gradient.addColorStop(0, withAlpha(lighten(tileColor, 0.3), 0.25));
        gradient.addColorStop(0.5, withAlpha(tileColor, 0));
        gradient.addColorStop(1, withAlpha(darken(tileColor, 0.7), 0.15));

        ctx.beginPath();
        ctx.moveTo(itl.x, itl.y);
        ctx.lineTo(itr.x, itr.y);
        ctx.lineTo(ibr.x, ibr.y);
        ctx.lineTo(ibl.x, ibl.y);
        ctx.closePath();
        ctx.fillStyle = gradient;
        ctx.fill();

        // Edge highlights for 3D effect
        ctx.strokeStyle = withAlpha(lighten(tileColor, 0.4), 0.3);
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(itl.x, itl.y);
        ctx.lineTo(itr.x, itr.y);
        ctx.stroke();

        ctx.strokeStyle = withAlpha(darken(tileColor, 0.5), 0.3);
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(ibr.x, ibr.y);
        ctx.lineTo(ibl.x, ibl.y);
        ctx.stroke();
      }
    }

    // Add occasional tiny imperfections (chips in the glaze).
    // chipDensity controls density per pixel (formerly hardcoded 0.00003). (pgen#2462)
    const chipDensity = getParam(options, paramDefs, 'chipDensity');
    const numChips = Math.floor(width * height * chipDensity);
    for (let i = 0; i < numChips; i++) {
      const chipX = rand() * width;
      const chipY = rand() * height;
      const chipSize = 1 + rand() * 2;
      ctx.fillStyle = withAlpha(groutColor, 0.4);
      ctx.beginPath();
      ctx.arc(chipX, chipY, chipSize, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
