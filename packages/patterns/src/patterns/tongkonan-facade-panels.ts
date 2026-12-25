import type { ParamDef, PatternGenerator, PatternOptions, SelectParamDef } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MOTIF_OPTIONS: SelectParamDef['options'] = [
  { value: 0, label: 'Pa Tedong' },
  { value: 1, label: 'Pa Barre Allo' },
  { value: 2, label: 'Pa Manuk Londong' },
];

export interface TongkonanSilhouette {
  leftTip: [number, number];
  rightTip: [number, number];
  saddle: [number, number];
  eaveY: number;
  bodyTop: number;
  bodyBottom: number;
  pileXs: number[];
  registerYs: number[];
}

export function buildTongkonanSilhouette(
  width: number,
  height: number,
  roofSweep: number,
  registerCount: number,
  pileSpacing: number,
): TongkonanSilhouette {
  const sweep = Math.max(0.4, Math.min(1, roofSweep));
  const eaveY = height * 0.42;
  const tipY = eaveY - height * (0.22 + sweep * 0.17);
  const saddleY = eaveY - height * (0.04 + sweep * 0.035);
  const bodyTop = eaveY + height * 0.035;
  const bodyBottom = height * 0.78;
  const registers = Math.max(2, Math.min(8, Math.round(registerCount)));
  const piles = Math.max(3, Math.min(8, Math.round(pileSpacing)));
  return {
    leftTip: [width * 0.015, tipY],
    rightTip: [width * 0.985, tipY],
    saddle: [width * 0.5, saddleY],
    eaveY,
    bodyTop,
    bodyBottom,
    pileXs: Array.from({ length: piles }, (_, index) => width * (0.2 + (index / (piles - 1)) * 0.6)),
    registerYs: Array.from({ length: registers + 1 }, (_, index) => bodyTop + ((bodyBottom - bodyTop) * index) / registers),
  };
}

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'roofSweep', label: 'Roof Sweep', min: 0.4, max: 1, step: 0.04, defaultValue: 0.72 },
  { type: 'slider', key: 'registerCount', label: 'Carved Registers', min: 2, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'pileSpacing', label: 'Pile Spacing', min: 3, max: 8, step: 1, defaultValue: 5 },
  { type: 'select', key: 'panelMotif', label: 'Panel Motif', options: MOTIF_OPTIONS, defaultValue: 0 },
  { type: 'slider', key: 'houseSpacing', label: 'House Spacing', min: 0.55, max: 1.3, step: 0.05, defaultValue: 0.88 },
];

function drawPanelMotif(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  width: number,
  height: number,
  motif: number,
): void {
  ctx.beginPath();
  if (motif === 0) {
    ctx.moveTo(cx - width * 0.42, cy + height * 0.24);
    ctx.quadraticCurveTo(cx, cy - height * 0.48, cx + width * 0.42, cy + height * 0.24);
    ctx.moveTo(cx - width * 0.28, cy + height * 0.18);
    ctx.quadraticCurveTo(cx, cy - height * 0.2, cx + width * 0.28, cy + height * 0.18);
  } else if (motif === 1) {
    ctx.arc(cx, cy, Math.min(width, height) * 0.28, 0, Math.PI * 2);
    for (let ray = 0; ray < 4; ray += 1) {
      const angle = ray * Math.PI / 2;
      ctx.moveTo(cx + Math.cos(angle) * width * 0.18, cy + Math.sin(angle) * height * 0.18);
      ctx.lineTo(cx + Math.cos(angle) * width * 0.42, cy + Math.sin(angle) * height * 0.42);
    }
  } else {
    ctx.moveTo(cx - width * 0.4, cy);
    ctx.lineTo(cx, cy - height * 0.35);
    ctx.lineTo(cx + width * 0.4, cy);
    ctx.lineTo(cx, cy + height * 0.35);
    ctx.closePath();
  }
  ctx.stroke();
}

// scheme-mode: semantic — roof, carved facade registers, and piles use the foreground pool
export const tongkonanFacadePanels: PatternGenerator = {
  name: 'tongkonan-facade-panels',
  displayName: 'Tongkonan Facade Panels',
  description: 'Torajan raised houses carry deeply upturned boat-saddle roofs above subordinate carved registers and a visible timber pile structure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const roofSweep = getParam(options, paramDefs, 'roofSweep');
    const registerCount = getParam(options, paramDefs, 'registerCount');
    const pileSpacing = getParam(options, paramDefs, 'pileSpacing');
    const panelMotif = getParam(options, paramDefs, 'panelMotif');
    const houseSpacing = getParam(options, paramDefs, 'houseSpacing');
    const target = width > height * 1.45 ? 3 : width > height * 0.82 ? 2 : 1;
    const houseCount = houseSpacing > 1.12 ? 1 : target;
    const sceneWidth = width / granularity;
    const sceneHeight = height / granularity;
    const cellWidth = sceneWidth / houseCount;
    const houseWidth = cellWidth * Math.min(0.96, houseSpacing);
    const houseHeight = Math.min(sceneHeight * 0.88, houseWidth * 1.02);
    const sceneX = (width - sceneWidth) / 2;
    const sceneY = (height - houseHeight) / 2;

    for (let house = 0; house < houseCount; house += 1) {
      const left = sceneX + house * cellWidth + (cellWidth - houseWidth) / 2;
      const silhouette = buildTongkonanSilhouette(houseWidth, houseHeight, roofSweep, registerCount, pileSpacing);
      const x = (value: number): number => left + value;
      const y = (value: number): number => sceneY + value;
      const roofColor = fgColors[(house + 0) % fgColors.length];
      const panelColor = fgColors[(house + 1) % fgColors.length];
      const lineColor = fgColors[(house + 2) % fgColors.length];

      ctx.fillStyle = darken(roofColor, 0.3);
      ctx.beginPath();
      ctx.moveTo(x(silhouette.leftTip[0]), y(silhouette.leftTip[1]));
      ctx.quadraticCurveTo(x(houseWidth * 0.24), y(silhouette.eaveY * 0.93), x(silhouette.saddle[0]), y(silhouette.saddle[1]));
      ctx.quadraticCurveTo(x(houseWidth * 0.76), y(silhouette.eaveY * 0.93), x(silhouette.rightTip[0]), y(silhouette.rightTip[1]));
      ctx.quadraticCurveTo(x(houseWidth * 0.76), y(silhouette.eaveY * 1.12), x(houseWidth * 0.5), y(silhouette.eaveY));
      ctx.quadraticCurveTo(x(houseWidth * 0.24), y(silhouette.eaveY * 1.12), x(silhouette.leftTip[0]), y(silhouette.leftTip[1]));
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = roofColor;
      ctx.lineWidth = Math.max(1, houseWidth * 0.012);
      ctx.stroke();

      const bodyLeft = x(houseWidth * 0.17);
      const bodyWidth = houseWidth * 0.66;
      ctx.fillStyle = withAlpha(panelColor, 0.48);
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = Math.max(0.8, houseWidth * 0.007);
      ctx.beginPath();
      ctx.moveTo(x(houseWidth * 0.5), y(silhouette.eaveY * 0.94));
      ctx.lineTo(bodyLeft + bodyWidth, y(silhouette.bodyTop));
      ctx.lineTo(bodyLeft, y(silhouette.bodyTop));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = withAlpha(panelColor, 0.36);
      ctx.fillRect(bodyLeft, y(silhouette.bodyTop), bodyWidth, silhouette.bodyBottom - silhouette.bodyTop);
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = Math.max(0.8, houseWidth * 0.006);
      for (let register = 0; register < silhouette.registerYs.length - 1; register += 1) {
        const y0 = y(silhouette.registerYs[register]);
        const y1 = y(silhouette.registerYs[register + 1]);
        ctx.strokeRect(bodyLeft, y0, bodyWidth, y1 - y0);
        const panels = 4;
        for (let panel = 0; panel < panels; panel += 1) {
          const panelW = bodyWidth / panels;
          drawPanelMotif(ctx, bodyLeft + (panel + 0.5) * panelW, (y0 + y1) / 2, panelW * 0.85, (y1 - y0) * 0.8, panelMotif);
        }
      }

      ctx.strokeStyle = darken(lineColor, 0.48);
      ctx.lineWidth = Math.max(1, houseWidth * 0.018);
      for (const pileX of silhouette.pileXs) {
        ctx.beginPath();
        ctx.moveTo(x(pileX), y(silhouette.bodyBottom));
        ctx.lineTo(x(pileX - houseWidth * 0.025), y(houseHeight * 0.97));
        ctx.stroke();
      }
      ctx.strokeStyle = withAlpha(bg, 0.7);
      ctx.lineWidth = Math.max(0.8, houseWidth * 0.008);
      ctx.beginPath();
      ctx.moveTo(x(houseWidth * 0.09), y(silhouette.eaveY * 1.03));
      ctx.lineTo(x(houseWidth * 0.91), y(silhouette.eaveY * 1.03));
      ctx.stroke();
    }
  },
};
