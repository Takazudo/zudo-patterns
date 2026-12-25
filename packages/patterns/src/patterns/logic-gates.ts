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
    key: 'gateSize',
    label: 'Gate Size',
    min: 20,
    max: 80,
    step: 2,
    defaultValue: 40,
  },
];

// scheme-mode: minimal-2
export const logicGates: PatternGenerator = {
  name: 'logic-gates',
  displayName: 'Logic Gate Schematic',
  description: 'A schematic field of logic-gate symbols wired together, AND and OR and NOT shapes linked by signal lines into the diagram of a digital circuit.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gateSize = getParam(options, paramDefs, 'gateSize') * granularity;
    const lineColor = fgColors[0];
    const wireColor = fgColors[1 % fgColors.length];

    const cellW = gateSize * 2.5;
    const cellH = gateSize * 2;
    const cols = Math.ceil(width / cellW) + 2;
    const rows = Math.ceil(height / cellH) + 2;
    const { ox, oy } = centeredGridOrigin(width, height, cellW);

    ctx.lineWidth = Math.max(1, gateSize * 0.06);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    function drawAnd(cx: number, cy: number, size: number): void {
      const w = size;
      const h = size * 0.7;
      ctx.strokeStyle = lineColor;
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, cy - h / 2);
      ctx.lineTo(cx, cy - h / 2);
      ctx.arc(cx, cy, h / 2, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(cx - w / 2, cy + h / 2);
      ctx.closePath();
      ctx.stroke();
      // input wires
      ctx.strokeStyle = wireColor;
      ctx.beginPath();
      ctx.moveTo(cx - w, cy - h / 4); ctx.lineTo(cx - w / 2, cy - h / 4);
      ctx.moveTo(cx - w, cy + h / 4); ctx.lineTo(cx - w / 2, cy + h / 4);
      // output wire
      ctx.moveTo(cx + h / 2, cy); ctx.lineTo(cx + w, cy);
      ctx.stroke();
    }

    function drawOr(cx: number, cy: number, size: number): void {
      const w = size;
      const h = size * 0.7;
      ctx.strokeStyle = lineColor;
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, cy - h / 2);
      ctx.quadraticCurveTo(cx, cy - h / 2, cx + h / 2, cy);
      ctx.quadraticCurveTo(cx, cy + h / 2, cx - w / 2, cy + h / 2);
      ctx.quadraticCurveTo(cx - w * 0.2, cy, cx - w / 2, cy - h / 2);
      ctx.stroke();
      // input/output wires
      ctx.strokeStyle = wireColor;
      ctx.beginPath();
      ctx.moveTo(cx - w, cy - h / 4); ctx.lineTo(cx - w / 2, cy - h / 4);
      ctx.moveTo(cx - w, cy + h / 4); ctx.lineTo(cx - w / 2, cy + h / 4);
      ctx.moveTo(cx + h / 2, cy); ctx.lineTo(cx + w, cy);
      ctx.stroke();
    }

    function drawNot(cx: number, cy: number, size: number): void {
      const w = size * 0.7;
      const h = size * 0.6;
      const bubbleR = size * 0.08;
      ctx.strokeStyle = lineColor;
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, cy - h / 2);
      ctx.lineTo(cx + w / 2 - bubbleR * 2, cy);
      ctx.lineTo(cx - w / 2, cy + h / 2);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx + w / 2 - bubbleR, cy, bubbleR, 0, Math.PI * 2);
      ctx.stroke();
      // wires
      ctx.strokeStyle = wireColor;
      ctx.beginPath();
      ctx.moveTo(cx - w, cy); ctx.lineTo(cx - w / 2, cy);
      ctx.moveTo(cx + w / 2, cy); ctx.lineTo(cx + w, cy);
      ctx.stroke();
    }

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cellW + ox + cellW / 2;
        const cy = row * cellH + oy + cellH / 2;

        if (cx < -gateSize * 2 || cx > width + gateSize * 2) { rand(); continue; }
        if (cy < -gateSize * 2 || cy > height + gateSize * 2) { rand(); continue; }

        const gateType = Math.floor(rand() * 3);
        if (gateType === 0) drawAnd(cx, cy, gateSize);
        else if (gateType === 1) drawOr(cx, cy, gateSize);
        else drawNot(cx, cy, gateSize);
      }
    }
  },
};
