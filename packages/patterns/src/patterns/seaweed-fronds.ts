import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'leafletCount',
    label: 'Leaflet Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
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
];

function drawFrond(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  stipeLen: number,
  leafletCount: number,
  fgColor: string,
  bgColor: string,
): void {
  // Draw the central stipe (vertical)
  ctx.strokeStyle = fgColor;
  ctx.lineWidth = Math.max(1, stipeLen * 0.025);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - stipeLen);
  ctx.stroke();

  // Draw pinnate leaflets along the stipe
  const leafletSpacing = stipeLen / (leafletCount + 1);
  ctx.lineWidth = Math.max(0.5, stipeLen * 0.012);

  for (let li = 1; li <= leafletCount; li++) {
    const ly = y - li * leafletSpacing;
    // Leaflet length decays toward the tip (linear decay)
    const tFraction = li / (leafletCount + 1);
    const maxLeafletLen = stipeLen * 0.3;
    const leafletLen = maxLeafletLen * (1 - tFraction * 0.7);

    if (leafletLen < 1) continue;

    // Angle: droop outward and slightly down
    const angle = 55; // degrees from vertical

    // Left leaflet
    ctx.strokeStyle = li % 2 === 0 ? fgColor : bgColor;
    ctx.beginPath();
    ctx.moveTo(x, ly);
    ctx.lineTo(
      x - Math.sin((angle * Math.PI) / 180) * leafletLen,
      ly + Math.cos((angle * Math.PI) / 180) * leafletLen * 0.4,
    );
    ctx.stroke();

    // Right leaflet
    ctx.strokeStyle = li % 2 === 0 ? bgColor : fgColor;
    ctx.beginPath();
    ctx.moveTo(x, ly);
    ctx.lineTo(
      x + Math.sin((angle * Math.PI) / 180) * leafletLen,
      ly + Math.cos((angle * Math.PI) / 180) * leafletLen * 0.4,
    );
    ctx.stroke();
  }
}

// scheme-mode: semantic
export const seaweedFronds: PatternGenerator = {
  name: 'seaweed-fronds',
  displayName: 'Seaweed Frond Rows',
  description: 'Ribboned kelp blades branching pinnately from a central stipe, rows of swaying fronds whose leaflets shrink toward each feathered tip.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const leafletCount = Math.round(getParam(options, paramDefs, 'leafletCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Row height
    const rowH = Math.max(16, height / (rowCount * granularity));
    const stipeLen = Math.max(10, rowH * 0.8);

    // Number of fronds per row
    const frondSpacing = Math.max(16, stipeLen * 0.6 / granularity);
    const numFronds = Math.ceil(width / frondSpacing) + 2;

    const totalRows = Math.ceil(height / rowH) + 2;

    const { oy } = centeredGridOrigin(width, height, rowH);

    ctx.lineCap = 'round';

    for (let row = -1; row < totalRows; row++) {
      const rowY = row * rowH + rowH + oy;
      const colorIdx = wrapIndex(row, fgColors.length);
      const fgColor = fgColors[colorIdx];
      const bgColor = fgColors[(colorIdx + 1) % fgColors.length];

      for (let fi = -1; fi < numFronds; fi++) {
        const fx = fi * frondSpacing + frondSpacing * 0.5;
        // Consume rand unconditionally for PRNG stability
        const xJitter = (rand() * 2 - 1) * frondSpacing * 0.2;
        const yJitter = (rand() * 2 - 1) * rowH * 0.1;
        const sway = (rand() * 2 - 1) * 8; // slight horizontal sway — unused but consumed

        void sway; // consumed unconditionally above

        drawFrond(ctx, fx + xJitter, rowY + yJitter, stipeLen, leafletCount, fgColor, bgColor);
      }
    }
  },
};
