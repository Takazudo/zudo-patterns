import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellCount',
    label: 'Cell Count',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'stomataDensity',
    label: 'Stomata Density',
    type: 'slider',
    min: 0.1,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const leafStomata: PatternGenerator = {
  name: 'leaf-stomata',
  displayName: 'Vein Stomata Leaf',
  description: 'A leaf epidermis peel showing jigsaw pavement cells laced by branching veins, with paired guard-cell stomata dotting the wavy-walled cellular mosaic.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellCount = Math.max(3, Math.round(getParam(options, paramDefs, 'cellCount') / granularity));
    const stomataDensity = getParam(options, paramDefs, 'stomataDensity');

    const cellColor = fgColors[0];
    const veinColor = darken(cellColor, 0.2);

    // Noise for wavy edges
    const noise2D = createNoise2D(rand);

    // Scatter Voronoi seed points
    const seeds: { x: number; y: number }[] = [];
    for (let i = 0; i < cellCount; i++) {
      seeds.push({ x: rand() * width, y: rand() * height });
    }

    // Pixel-by-pixel Voronoi with wavy distortion for jigsaw look
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Parse colors
    const parseHex = (hex: string): [number, number, number] => {
      const h = hex.replace('#', '');
      return [
        parseInt(h.substring(0, 2), 16),
        parseInt(h.substring(2, 4), 16),
        parseInt(h.substring(4, 6), 16),
      ];
    };

    const [cr, cg, cb] = parseHex(cellColor);
    const [vr, vg, vb] = parseHex(veinColor);
    const [bgr, bgg, bgb] = parseHex(bg);

    const noiseScale = 0.08;
    const warpAmt = Math.min(width, height) * 0.04;
    const borderThresh = 2.5;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Warp the position with noise for wavy/jigsaw edges
        const nx = noise2D(x * noiseScale, y * noiseScale) * warpAmt;
        const ny = noise2D(x * noiseScale + 100, y * noiseScale + 100) * warpAmt;
        const wx = x + nx;
        const wy = y + ny;

        let minDist = Infinity;
        let secondDist = Infinity;

        for (let i = 0; i < seeds.length; i++) {
          const dx = wx - seeds[i].x;
          const dy = wy - seeds[i].y;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < minDist) {
            secondDist = minDist;
            minDist = d;
          } else if (d < secondDist) {
            secondDist = d;
          }
        }

        const idx = (y * width + x) * 4;
        const border = secondDist - minDist;

        if (border < borderThresh) {
          // Vein/wall
          data[idx] = vr;
          data[idx + 1] = vg;
          data[idx + 2] = vb;
        } else {
          // Cell interior — slightly tinted bg
          const t = 0.25;
          data[idx] = Math.round(bgr * (1 - t) + cr * t);
          data[idx + 1] = Math.round(bgg * (1 - t) + cg * t);
          data[idx + 2] = Math.round(bgb * (1 - t) + cb * t);
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);

    // Draw vein overlay (branching lines through Voronoi centers)
    ctx.strokeStyle = veinColor;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.5, Math.min(width, height) * 0.008);
    ctx.globalAlpha = 0.5;
    for (let i = 0; i < seeds.length; i++) {
      // Connect each seed to its nearest neighbor
      let nearDist = Infinity;
      let nearJ = -1;
      for (let j = 0; j < seeds.length; j++) {
        if (j === i) continue;
        const dx = seeds[i].x - seeds[j].x;
        const dy = seeds[i].y - seeds[j].y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < nearDist) {
          nearDist = d;
          nearJ = j;
        }
      }
      if (nearJ >= 0) {
        ctx.beginPath();
        ctx.moveTo(seeds[i].x, seeds[i].y);
        ctx.lineTo(seeds[nearJ].x, seeds[nearJ].y);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Draw stomata (paired kidney-bean shapes) near cell centers
    const stompColor = darken(veinColor, 0.15);
    const stompCount = Math.max(1, Math.round(cellCount * stomataDensity));
    // Consume rand for stomata positions
    for (let i = 0; i < stompCount; i++) {
      const seedIdx = Math.floor(rand() * seeds.length);
      const sx = seeds[seedIdx % seeds.length].x;
      const sy = seeds[seedIdx % seeds.length].y;
      const sr = Math.max(1.5, Math.min(width, height) * 0.018);
      const sAngle = rand() * Math.PI;

      // Two guard cells (ellipses) flanking a pore
      ctx.fillStyle = stompColor;
      ctx.globalAlpha = 0.8;
      for (const side of [-1, 1]) {
        const gx = sx + Math.cos(sAngle + Math.PI / 2) * sr * 0.5 * side;
        const gy = sy + Math.sin(sAngle + Math.PI / 2) * sr * 0.5 * side;
        ctx.save();
        ctx.translate(gx, gy);
        ctx.rotate(sAngle);
        ctx.beginPath();
        ctx.ellipse(0, 0, sr * 0.8, sr * 0.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }
  },
};
