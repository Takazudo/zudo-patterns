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
    key: 'hexSize',
    label: 'Hex Size',
    min: 10,
    max: 50,
    step: 2,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'linkDensity',
    label: 'Link Density',
    min: 0.2,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.6,
  },
];

// scheme-mode: minimal-2
export const hexGridNetwork: PatternGenerator = {
  name: 'hex-grid-network',
  displayName: 'Hex Grid Network',
  description: 'A strategy-game hex tiling overlaid with a routed link network, connector lines hopping cell to cell with junction nodes across the hexagonal board.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const hexSize = getParam(options, paramDefs, 'hexSize') * granularity;
    const linkDensity = getParam(options, paramDefs, 'linkDensity');

    const lineColor = fgColors[0];
    const nodeColor = fgColors[1 % fgColors.length];

    // Hex grid dimensions
    const hexW = hexSize * Math.sqrt(3);
    const hexH = hexSize * 2;
    const hexRowH = hexH * 0.75;

    const cols = Math.ceil(width / hexW) + 3;
    const rows = Math.ceil(height / hexRowH) + 3;

    const { ox } = centeredGridOrigin(width, height, hexW);
    const oy = -(hexRowH * Math.ceil(2 / hexRowH));

    // Collect hex centers
    const centers: { x: number; y: number }[] = [];

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * hexW + (row % 2 === 0 ? 0 : hexW / 2) + ox;
        const cy = row * hexRowH + oy;
        centers.push({ x: cx, y: cy });
      }
    }

    // Draw hex outlines
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.max(0.5, hexSize * 0.06);
    ctx.globalAlpha = 0.5;
    for (const c of centers) {
      if (c.x < -hexSize * 2 || c.x > width + hexSize * 2) continue;
      if (c.y < -hexSize * 2 || c.y > height + hexSize * 2) continue;

      ctx.beginPath();
      for (let a = 0; a < 6; a++) {
        const angle = (a * Math.PI) / 3 - Math.PI / 6;
        const px = c.x + hexSize * Math.cos(angle);
        const py = c.y + hexSize * Math.sin(angle);
        if (a === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Draw link network: connect nearby centers
    ctx.strokeStyle = nodeColor;
    ctx.lineWidth = Math.max(1, hexSize * 0.1);
    const visibleCenters = centers.filter(c =>
      c.x >= -hexSize && c.x <= width + hexSize &&
      c.y >= -hexSize && c.y <= height + hexSize
    );

    for (let i = 0; i < visibleCenters.length; i++) {
      const ca = visibleCenters[i];
      // Check linkDensity unconditionally
      const doLink = rand() < linkDensity;
      if (!doLink) continue;

      // Find adjacent centers (distance ≈ hexW)
      for (let j = i + 1; j < visibleCenters.length; j++) {
        const cb = visibleCenters[j];
        const d = Math.hypot(cb.x - ca.x, cb.y - ca.y);
        if (d < hexW * 1.1 && d > hexW * 0.5) {
          ctx.beginPath();
          ctx.moveTo(ca.x, ca.y);
          ctx.lineTo(cb.x, cb.y);
          ctx.stroke();
          break;
        }
      }
    }

    // Draw junction node dots at visible centers
    const nodeR = Math.max(2, hexSize * 0.12);
    ctx.fillStyle = nodeColor;
    for (const c of visibleCenters) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, nodeR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
