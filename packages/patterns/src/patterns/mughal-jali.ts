import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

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
    key: 'webThickness',
    label: 'Web Thickness',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
    advanced: true,
  },
];

// scheme-mode: minimal-2
export const mughalJali: PatternGenerator = {
  name: 'mughal-jali',
  displayName: 'Mughal Jali Screen',
  description:
    'A pierced Mughal jali of interlocking eight-point stars and crosses cut into stone, the lattice openwork casting a delicate filigree of geometric voids.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const webThick = getParam(options, paramDefs, 'webThickness');

    // Consume rand unconditionally
    void rand();

    const stone = fgColors[0]; // stone color (two-tone: bg = void, fg[0] = stone)
    void bg;

    const cell = Math.max(12, (Math.max(width, height) / 6) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Fill entire canvas with stone first, then cut voids
    ctx.fillStyle = stone;
    ctx.fillRect(0, 0, width, height);

    // Cut voids: eight-pointed star voids at each cell
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell * 2 || cx > width + cell * 2) continue;
        if (cy < -cell * 2 || cy > height + cell * 2) continue;

        // Eight-point star void (octagram)
        const outerR = cell * (0.5 - webThick / 2);
        const innerR = outerR * 0.414; // tan(π/8) for a perfect octagram
        const points = 8;

        ctx.beginPath();
        for (let i = 0; i < points * 2; i++) {
          const angle = (i / (points * 2)) * Math.PI * 2 - Math.PI / 8;
          const r = i % 2 === 0 ? outerR : innerR;
          const x = cx + Math.cos(angle) * r;
          const y = cy + Math.sin(angle) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = bg;
        ctx.fill();

        // Square void in center between stars (cross void)
        const crossSize = cell * webThick * 0.65;
        ctx.beginPath();
        ctx.rect(cx - crossSize / 2, cy - crossSize / 2, crossSize, crossSize);
        ctx.fillStyle = bg;
        ctx.fill();
      }
    }

    // Add cross-shaped voids at grid intersections
    for (let row = -2; row < rows + 1; row++) {
      for (let col = -2; col < cols + 1; col++) {
        const ix = col * cell + ox;
        const iy = row * cell + oy;
        if (ix < -cell * 2 || ix > width + cell * 2) continue;
        if (iy < -cell * 2 || iy > height + cell * 2) continue;

        const armLen = cell * (0.5 - webThick / 2);
        const armW = cell * webThick * 0.6;

        // Horizontal arm
        ctx.beginPath();
        ctx.rect(ix - armLen, iy - armW / 2, armLen * 2, armW);
        ctx.fillStyle = bg;
        ctx.fill();

        // Vertical arm
        ctx.beginPath();
        ctx.rect(ix - armW / 2, iy - armLen, armW, armLen * 2);
        ctx.fillStyle = bg;
        ctx.fill();
      }
    }
  },
};
