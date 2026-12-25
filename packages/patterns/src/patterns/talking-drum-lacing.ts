import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'drumCount',
    label: 'Drum Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'waistRatio',
    label: 'Waist Ratio',
    min: 0.28,
    max: 0.68,
    step: 0.02,
    defaultValue: 0.48,
  },
  {
    type: 'slider',
    key: 'cordCount',
    label: 'Cord Count',
    min: 5,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'rimThickness',
    label: 'Rim Thickness',
    min: 0.03,
    max: 0.14,
    step: 0.01,
    defaultValue: 0.07,
  },
  {
    type: 'slider',
    key: 'lacingTension',
    label: 'Lacing Tension',
    min: 0.25,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
];

export interface DrumLacingNode {
  x: number;
  y: number;
  rim: 'top' | 'bottom';
}

export interface DrumLacingSegment {
  from: number;
  to: number;
  controlX: number;
  controlY: number;
}

export interface TalkingDrumGeometry {
  width: number;
  height: number;
  waistHalfWidth: number;
  nodes: DrumLacingNode[];
  segments: DrumLacingSegment[];
}

export function buildTalkingDrumGeometry(
  widthInput: number,
  heightInput: number,
  waistRatioInput: number,
  cordCountInput: number,
  lacingTensionInput: number,
): TalkingDrumGeometry {
  const width = Math.max(4, widthInput);
  const height = Math.max(6, heightInput);
  const waistRatio = Math.max(0.28, Math.min(0.68, waistRatioInput));
  const cordCount = Math.max(5, Math.min(18, Math.round(cordCountInput)));
  const tension = Math.max(0.25, Math.min(1, lacingTensionInput));
  const nodes: DrumLacingNode[] = [];
  const nodeCount = cordCount * 2 + 1;
  for (let i = 0; i < nodeCount; i++) {
    const top = (i & 1) === 0;
    const ordinal = Math.floor(i / 2);
    const rimPosition = top ? ordinal / cordCount : (ordinal + 0.5) / cordCount;
    const x = -width * 0.42 + width * 0.84 * rimPosition;
    nodes.push({ x, y: top ? -height / 2 : height / 2, rim: top ? 'top' : 'bottom' });
  }
  const segments: DrumLacingSegment[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const from = nodes[i];
    const to = nodes[i + 1];
    const direction = (i & 1) === 0 ? 1 : -1;
    const middleX = (from.x + to.x) / 2;
    const pulledX = middleX * (1 - tension * (1 - waistRatio)) + direction * width * 0.025 * (1 - tension);
    segments.push({ from: i, to: i + 1, controlX: pulledX, controlY: 0 });
  }
  return { width, height, waistHalfWidth: width * waistRatio / 2, nodes, segments };
}

/**
 * Talking drum lacing — hourglass shells whose paired heads are joined by one
 * uninterrupted zigzag tension cord pulled inward at the waist.
 */
// scheme-mode: semantic — drum shells, paired rims and tension cords use foreground colors over the background
export const talkingDrumLacing: PatternGenerator = {
  name: 'talking-drum-lacing',
  displayName: 'Talking Drum Lacing',
  description: 'Hourglass talking drums with paired hide rims joined by continuous head-to-head zigzag tension cords',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const drumCount = getParam(options, paramDefs, 'drumCount');
    const waistRatio = getParam(options, paramDefs, 'waistRatio');
    const cordCount = getParam(options, paramDefs, 'cordCount');
    const rimThickness = getParam(options, paramDefs, 'rimThickness');
    const lacingTension = getParam(options, paramDefs, 'lacingTension');

    const minDim = Math.min(width, height);
    const cellWidth = Math.max(12, (minDim * 1.05) / (drumCount * granularity));
    const drumWidth = cellWidth * 0.72;
    const drumHeight = drumWidth * 1.42;
    const rowStep = drumHeight * 1.18;
    const cols = Math.ceil(width / cellWidth) + 4;
    const rows = Math.ceil(height / rowStep) + 4;
    const { ox } = centeredGridOrigin(width, height, cellWidth);
    const { oy } = centeredGridOrigin(width, height, rowStep);
    const geometry = buildTalkingDrumGeometry(
      drumWidth,
      drumHeight,
      waistRatio,
      cordCount,
      lacingTension,
    );

    for (let row = -2; row < rows; row++) {
      const rowOffset = (row & 1) === 0 ? 0 : cellWidth / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * cellWidth + rowOffset + ox;
        const cy = row * rowStep + oy;
        const colorRoll = rand();
        const colorOffset = Math.floor(colorRoll * fgColors.length);
        if (
          cx + drumWidth < 0 || cx - drumWidth > width ||
          cy + drumHeight < 0 || cy - drumHeight > height
        ) continue;

        const shellColor = fgColors[colorOffset % fgColors.length];
        const cordColor = fgColors[(colorOffset + 1) % fgColors.length];
        const halfW = geometry.width / 2;
        const halfH = geometry.height / 2;
        const waist = geometry.waistHalfWidth;

        ctx.globalAlpha = 0.34;
        ctx.fillStyle = shellColor;
        ctx.beginPath();
        ctx.moveTo(cx - halfW, cy - halfH);
        ctx.bezierCurveTo(cx - halfW, cy - halfH * 0.44, cx - waist, cy - halfH * 0.18, cx - waist, cy);
        ctx.bezierCurveTo(cx - waist, cy + halfH * 0.18, cx - halfW, cy + halfH * 0.44, cx - halfW, cy + halfH);
        ctx.lineTo(cx + halfW, cy + halfH);
        ctx.bezierCurveTo(cx + halfW, cy + halfH * 0.44, cx + waist, cy + halfH * 0.18, cx + waist, cy);
        ctx.bezierCurveTo(cx + waist, cy - halfH * 0.18, cx + halfW, cy - halfH * 0.44, cx + halfW, cy - halfH);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;

        ctx.strokeStyle = cordColor;
        ctx.lineWidth = Math.max(0.7, drumWidth * 0.018);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        const first = geometry.nodes[0];
        ctx.moveTo(cx + first.x, cy + first.y);
        for (const segment of geometry.segments) {
          const to = geometry.nodes[segment.to];
          ctx.quadraticCurveTo(
            cx + segment.controlX,
            cy + segment.controlY,
            cx + to.x,
            cy + to.y,
          );
        }
        ctx.stroke();

        const rimWidth = Math.max(1.2, drumWidth * rimThickness);
        ctx.strokeStyle = shellColor;
        ctx.lineWidth = rimWidth;
        for (const rimY of [-halfH, halfH]) {
          ctx.beginPath();
          ctx.ellipse(cx, cy + rimY, halfW, Math.max(1.5, drumWidth * 0.09), 0, 0, TAU);
          ctx.stroke();
        }

        ctx.fillStyle = cordColor;
        for (const node of geometry.nodes) {
          ctx.beginPath();
          ctx.arc(cx + node.x, cy + node.y, Math.max(0.8, rimWidth * 0.28), 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;
  },
};
