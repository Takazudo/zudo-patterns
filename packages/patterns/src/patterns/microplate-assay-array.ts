import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, lighten, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'select', key: 'plateFormat', label: 'Plate Format', options: [{ value: 96, label: '96 wells' }, { value: 384, label: '384 wells' }], defaultValue: 96 },
  { type: 'slider', key: 'wellRadius', label: 'Well Radius', min: 0.28, max: 0.47, step: 0.01, defaultValue: 0.39 },
  { type: 'slider', key: 'replicateSpan', label: 'Replicate Span', min: 1, max: 4, step: 1, defaultValue: 3 },
  { type: 'select', key: 'responseCurve', label: 'Response Curve', options: [{ value: 0, label: 'Linear' }, { value: 1, label: 'Sigmoid' }, { value: 2, label: 'Steep sigmoid' }], defaultValue: 1 },
  { type: 'slider', key: 'missingWellRate', label: 'Missing Wells', min: 0, max: 0.22, step: 0.01, defaultValue: 0.03 },
];

export interface AssayWell {
  row: number;
  column: number;
  dose: number;
  response: number;
  missing: boolean;
  standard: boolean;
  replicate: number;
}

export function assayDoseResponse(dose: number, curve: number): number {
  const x = Math.max(0, Math.min(1, dose));
  if (curve === 0) return x;
  const steepness = curve === 2 ? 14 : 7;
  const lo = 1 / (1 + Math.exp(steepness * 0.5));
  const hi = 1 / (1 + Math.exp(-steepness * 0.5));
  return (1 / (1 + Math.exp(-steepness * (x - 0.5))) - lo) / (hi - lo);
}

export function buildAssayWells(format: number, replicateSpan: number, curve: number, missingRate: number): AssayWell[] {
  const rows = format === 384 ? 16 : 8;
  const columns = format === 384 ? 24 : 12;
  const reps = Math.max(1, Math.min(4, Math.round(replicateSpan)));
  const rate = Math.max(0, Math.min(0.22, missingRate));
  return Array.from({ length: rows * columns }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const doseGroup = Math.floor(column / reps);
    const groups = Math.max(2, Math.ceil(columns / reps));
    const dose = doseGroup / (groups - 1);
    return {
      row,
      column,
      dose,
      response: assayDoseResponse(dose, curve),
      missing: ((row * 43 + column * 71 + row * column * 13) % 101) / 101 < rate,
      standard: row === 0 || row === rows - 1,
      replicate: column % reps,
    };
  });
}

// scheme-mode: semantic — palette plate, wells, response fill, standards, and ticks
export const microplateAssayArray: PatternGenerator = {
  name: 'microplate-assay-array',
  displayName: 'Microplate Assay Array',
  description: 'A framed assay plate whose standards and replicated wells reveal a geometric dose-response series with sparse missing measurements.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const format = getParam(options, paramDefs, 'plateFormat');
    const radiusRatio = getParam(options, paramDefs, 'wellRadius');
    const replicateSpan = getParam(options, paramDefs, 'replicateSpan');
    const curve = getParam(options, paramDefs, 'responseCurve');
    const missingRate = getParam(options, paramDefs, 'missingWellRate');
    const rows = format === 384 ? 16 : 8;
    const columns = format === 384 ? 24 : 12;
    const wells = buildAssayWells(format, replicateSpan, curve, missingRate);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(granularity, granularity);
    const contextScale = Math.sqrt(granularity);
    const sceneW = (width / granularity) * contextScale;
    const sceneH = (height / granularity) * contextScale;
    const aspect = columns / rows;
    const plateW = Math.min(sceneW * 0.88, sceneH * 0.78 * aspect);
    const plateH = plateW / aspect;
    const pad = Math.max(3, plateH * 0.12);
    const left = -plateW / 2;
    const top = -plateH / 2;
    const pitchX = (plateW - pad * 2) / columns;
    const pitchY = (plateH - pad * 2) / rows;
    const radius = Math.max(0.7, Math.min(pitchX, pitchY) * radiusRatio);
    const plate = fgColors[0];
    const rim = fgColors[1 % fgColors.length];
    const signal = fgColors[2 % fgColors.length];
    const standard = fgColors[3 % fgColors.length];

    ctx.fillStyle = withAlpha(rim, 0.32);
    ctx.beginPath();
    ctx.roundRect(left + plateH * 0.025, top + plateH * 0.035, plateW, plateH, plateH * 0.07);
    ctx.fill();
    ctx.fillStyle = plate;
    ctx.beginPath();
    ctx.roundRect(left, top, plateW, plateH, plateH * 0.07);
    ctx.fill();
    ctx.strokeStyle = rim;
    ctx.lineWidth = Math.max(0.8, plateH * 0.012);
    ctx.stroke();

    for (const well of wells) {
      const x = left + pad + (well.column + 0.5) * pitchX;
      const y = top + pad + (well.row + 0.5) * pitchY;
      ctx.fillStyle = darken(plate, 0.42);
      ctx.beginPath();
      ctx.arc(x, y, radius * 1.12, 0, Math.PI * 2);
      ctx.fill();
      if (well.missing) {
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.7, radius * 0.32);
        ctx.beginPath();
        ctx.moveTo(x - radius * 0.55, y - radius * 0.55);
        ctx.lineTo(x + radius * 0.55, y + radius * 0.55);
        ctx.moveTo(x + radius * 0.55, y - radius * 0.55);
        ctx.lineTo(x - radius * 0.55, y + radius * 0.55);
        ctx.stroke();
        continue;
      }
      const response = well.standard ? well.dose : Math.max(0, Math.min(1, well.response + (well.replicate - 1.5) * 0.025));
      ctx.fillStyle = withAlpha(well.standard ? standard : signal, 0.22 + response * 0.78);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      // Offset meniscus highlight distinguishes liquid wells from plain dots/holes.
      ctx.strokeStyle = withAlpha(lighten(well.standard ? standard : signal, 0.58), 0.45 + response * 0.35);
      ctx.lineWidth = Math.max(0.45, radius * 0.18);
      ctx.beginPath();
      ctx.arc(x - radius * 0.13, y - radius * 0.16, radius * 0.63, Math.PI * 1.08, Math.PI * 1.82);
      ctx.stroke();
    }

    // Sparse geometric row/column ticks, kept readable without text glyphs.
    ctx.fillStyle = rim;
    for (let column = 0; column < columns; column += format === 384 ? 4 : 2) {
      const x = left + pad + (column + 0.5) * pitchX;
      ctx.fillRect(x - radius * 0.1, top + pad * 0.28, radius * 0.2, pad * 0.32);
    }
    for (let row = 0; row < rows; row += 2) {
      const y = top + pad + (row + 0.5) * pitchY;
      ctx.beginPath();
      ctx.moveTo(left + pad * 0.25, y);
      ctx.lineTo(left + pad * 0.55, y - radius * 0.24);
      ctx.lineTo(left + pad * 0.55, y + radius * 0.24);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  },
};
