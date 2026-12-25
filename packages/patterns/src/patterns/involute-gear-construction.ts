import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

export interface InvolutePoint {
  x: number;
  y: number;
  tangentX: number;
  tangentY: number;
  t: number;
}

export interface InvoluteConstruction {
  pitchRadius: number;
  baseRadius: number;
  addendumRadius: number;
  rootRadius: number;
  maxParameter: number;
  flank: InvolutePoint[];
}

export function sampleInvoluteConstruction(
  toothCount: number,
  pressureAngleDegrees: number,
  addendum: number,
  constructionExtent: number,
): InvoluteConstruction {
  const teeth = Math.max(6, Math.min(40, Math.round(toothCount)));
  const pressure = Math.max(12, Math.min(35, pressureAngleDegrees)) * Math.PI / 180;
  const pitchRadius = 1;
  const baseRadius = pitchRadius * Math.cos(pressure);
  const module = 2 / teeth;
  const addendumRadius = pitchRadius + module * Math.max(0.45, Math.min(1.5, addendum));
  const rootRadius = Math.max(baseRadius * 0.82, pitchRadius - module * 1.25);
  const naturalMax = Math.sqrt(Math.max(0, (addendumRadius / baseRadius) ** 2 - 1));
  const maxParameter = naturalMax * Math.max(0.55, Math.min(1, constructionExtent));
  const samples = Math.max(12, Math.min(48, Math.ceil(18 + teeth * 0.45)));
  const flank: InvolutePoint[] = [];
  for (let index = 0; index <= samples; index += 1) {
    const t = (index / samples) * maxParameter;
    const c = Math.cos(t);
    const s = Math.sin(t);
    flank.push({
      x: baseRadius * (c + t * s),
      y: baseRadius * (s - t * c),
      tangentX: baseRadius * c,
      tangentY: baseRadius * s,
      t,
    });
  }
  return { pitchRadius, baseRadius, addendumRadius, rootRadius, maxParameter, flank };
}

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'toothCount', label: 'Tooth Count', min: 8, max: 32, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'pressureAngle', label: 'Pressure Angle', min: 14, max: 32, step: 1, defaultValue: 20 },
  { type: 'slider', key: 'addendum', label: 'Addendum', min: 0.5, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'constructionExtent', label: 'Construction Extent', min: 0.55, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'plateCount', label: 'Plate Count', min: 1, max: 3, step: 1, defaultValue: 2 },
];

// scheme-mode: semantic — analytic circles, tangent strings, normals, and involute flanks use the foreground pool
export const involuteGearConstruction: PatternGenerator = {
  name: 'involute-gear-construction',
  displayName: 'Involute Gear Construction',
  description: 'Drafting plates expose pitch, base, addendum and root circles while tangent strings unwind analytic involute tooth flanks from the base circle.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const toothCount = Math.round(getParam(options, paramDefs, 'toothCount'));
    const pressureAngle = getParam(options, paramDefs, 'pressureAngle');
    const addendum = getParam(options, paramDefs, 'addendum');
    const constructionExtent = getParam(options, paramDefs, 'constructionExtent');
    const plateCount = Math.round(getParam(options, paramDefs, 'plateCount'));
    const construction = sampleInvoluteConstruction(toothCount, pressureAngle, addendum, constructionExtent);
    const sceneWidth = width / granularity;
    const sceneHeight = height / granularity;
    const sceneX = (width - sceneWidth) / 2;
    const sceneY = (height - sceneHeight) / 2;
    const columns = width > height * 1.35 ? plateCount : 1;
    const rows = Math.ceil(plateCount / columns);
    const cellW = sceneWidth / columns;
    const cellH = sceneHeight / rows;

    for (let plate = 0; plate < plateCount; plate += 1) {
      const col = plate % columns;
      const row = Math.floor(plate / columns);
      const cx = sceneX + (col + 0.5) * cellW;
      const cy = sceneY + (row + 0.5) * cellH;
      const scale = Math.min(cellW, cellH) * 0.38 / construction.addendumRadius;
      const radii = [construction.rootRadius, construction.baseRadius, construction.pitchRadius, construction.addendumRadius];
      ctx.lineWidth = Math.max(0.8, scale * 0.008);
      ctx.setLineDash([scale * 0.035, scale * 0.025]);
      for (let index = 0; index < radii.length; index += 1) {
        ctx.strokeStyle = withAlpha(fgColors[(index + plate) % fgColors.length], index === 1 ? 0.92 : 0.48);
        ctx.beginPath();
        ctx.arc(cx, cy, radii[index] * scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      const visibleTeeth = Math.min(toothCount, 32);
      const flankStep = Math.max(1, Math.floor(visibleTeeth / 12));
      for (let tooth = 0; tooth < visibleTeeth; tooth += flankStep) {
        const centerAngle = (tooth / visibleTeeth) * Math.PI * 2 + plate * 0.11;
        const halfTooth = Math.PI / visibleTeeth * 0.72;
        for (const side of [-1, 1] as const) {
          const rotation = centerAngle + side * halfTooth;
          const cosR = Math.cos(rotation);
          const sinR = Math.sin(rotation);
          ctx.strokeStyle = fgColors[(tooth + plate) % fgColors.length];
          ctx.lineWidth = Math.max(1, scale * 0.014);
          ctx.beginPath();
          for (let index = 0; index < construction.flank.length; index += 1) {
            const point = construction.flank[index];
            const py = point.y * side;
            const x = cx + (point.x * cosR - py * sinR) * scale;
            const y = cy + (point.x * sinR + py * cosR) * scale;
            if (index === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }

      const constructionStride = Math.max(2, Math.floor(construction.flank.length / 7));
      for (let index = constructionStride; index < construction.flank.length; index += constructionStride) {
        const point = construction.flank[index];
        const rotation = plate * 0.17;
        const cosR = Math.cos(rotation);
        const sinR = Math.sin(rotation);
        const tx = point.tangentX * cosR - point.tangentY * sinR;
        const ty = point.tangentX * sinR + point.tangentY * cosR;
        const px = point.x * cosR - point.y * sinR;
        const py = point.x * sinR + point.y * cosR;
        ctx.strokeStyle = withAlpha(fgColors[(plate + 3) % fgColors.length], 0.58);
        ctx.lineWidth = Math.max(0.7, scale * 0.008);
        ctx.beginPath();
        ctx.moveTo(cx + tx * scale, cy + ty * scale);
        ctx.lineTo(cx + px * scale, cy + py * scale);
        ctx.stroke();
        ctx.fillStyle = fgColors[(plate + 2) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx + tx * scale, cy + ty * scale, Math.max(1.2, scale * 0.015), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
