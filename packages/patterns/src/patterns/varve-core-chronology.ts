import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_CORES = 7;
const MAX_YEARS = 72;

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'coreCount', label: 'Core Count', min: 3, max: 7, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'years', label: 'Years', min: 12, max: 72, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'coupletContrast', label: 'Couplet Contrast', min: 0.15, max: 0.9, step: 0.05, defaultValue: 0.58 },
  { type: 'slider', key: 'hiatusRate', label: 'Hiatus Rate', min: 0, max: 0.35, step: 0.01, defaultValue: 0.08 },
  { type: 'slider', key: 'markerInterval', label: 'Ash Marker Interval', min: 5, max: 18, step: 1, defaultValue: 9 },
];

export interface VarveCoreModel {
  coreIndex: number;
  presentYears: number[];
  hiatusYears: number[];
}

/** Deterministic chronology shared by the renderer and causal contract tests. */
export function buildVarveChronology(
  coreCount: number,
  years: number,
  hiatusRate: number,
): VarveCoreModel[] {
  const count = Math.max(3, Math.min(MAX_CORES, Math.round(coreCount)));
  const yearCount = Math.max(12, Math.min(MAX_YEARS, Math.round(years)));
  const rate = Math.max(0, Math.min(0.35, hiatusRate));
  return Array.from({ length: count }, (_, coreIndex) => {
    const presentYears: number[] = [];
    const hiatusYears: number[] = [];
    for (let year = 0; year < yearCount; year++) {
      // End cores retain different deterministic gaps while the ash datum remains shared.
      const score = ((year * 37 + coreIndex * 53 + year * coreIndex * 11) % 101) / 101;
      if (coreIndex > 0 && score < rate) hiatusYears.push(year);
      else presentYears.push(year);
    }
    return { coreIndex, presentYears, hiatusYears };
  });
}

// scheme-mode: semantic — palette-derived sediment, ash, casing, and correlation tones
export const varveCoreChronology: PatternGenerator = {
  name: 'varve-core-chronology',
  displayName: 'Varve Core Chronology',
  description: 'Aligned sediment cores with annual light/dark couplets, hiatus offsets, ash datums, and cross-core correlation ties.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const coreCount = Math.round(getParam(options, paramDefs, 'coreCount'));
    const years = Math.round(getParam(options, paramDefs, 'years'));
    const contrast = getParam(options, paramDefs, 'coupletContrast');
    const hiatusRate = getParam(options, paramDefs, 'hiatusRate');
    const markerInterval = Math.round(getParam(options, paramDefs, 'markerInterval'));
    const models = buildVarveChronology(coreCount, years, hiatusRate);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(granularity, granularity);
    // Keep the zoom rooted at the center while retaining enough surrounding
    // context at high granularity to read multiple correlated cores.
    const contextScale = Math.sqrt(granularity);
    const sceneW = (width / granularity) * contextScale;
    const sceneH = (height / granularity) * contextScale;
    const margin = Math.max(5, Math.min(sceneW, sceneH) * 0.07);
    const top = -sceneH / 2 + margin;
    const bottom = sceneH / 2 - margin;
    const coreH = Math.max(12, bottom - top);
    const gap = Math.max(4, sceneW * 0.035);
    const coreW = Math.max(5, Math.min(sceneW * 0.13, (sceneW - margin * 2 - gap * (models.length - 1)) / models.length));
    const totalW = coreW * models.length + gap * (models.length - 1);
    const left = -totalW / 2;
    const pitch = coreH / years;
    const light = lighten(fgColors[0], contrast * 0.42);
    const dark = darken(fgColors[1 % fgColors.length], 0.28 + contrast * 0.55);
    const casing = fgColors[2 % fgColors.length];
    const ash = fgColors[3 % fgColors.length];

    // Shared ash datums and explicit ties make the separate cores one chronology.
    ctx.strokeStyle = withAlpha(ash, 0.66);
    ctx.lineWidth = Math.max(0.7, Math.min(sceneW, sceneH) * 0.004);
    ctx.setLineDash([Math.max(2, coreW * 0.18), Math.max(2, coreW * 0.12)]);
    for (let year = markerInterval; year < years; year += markerInterval) {
      const points = models.map((model, index) => {
        const before = model.hiatusYears.filter((missing) => missing < year).length;
        return { x: left + index * (coreW + gap) + coreW / 2, y: top + (year - before + 0.5) * pitch };
      });
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    for (const model of models) {
      const x = left + model.coreIndex * (coreW + gap);
      ctx.fillStyle = withAlpha(casing, 0.18);
      ctx.fillRect(x - coreW * 0.09, top - coreW * 0.08, coreW * 1.18, coreH + coreW * 0.16);
      let local = 0;
      for (let year = 0; year < years; year++) {
        if (model.hiatusYears.includes(year)) continue;
        const y = top + local * pitch;
        const annualH = Math.max(0.8, pitch * 0.96);
        ctx.fillStyle = light;
        ctx.fillRect(x, y, coreW, annualH * 0.55);
        ctx.fillStyle = dark;
        ctx.fillRect(x, y + annualH * 0.55, coreW, annualH * 0.45);
        local++;
      }
      // Wedge-shaped hiatus scars expose each local chronological offset.
      ctx.fillStyle = bg;
      for (const missing of model.hiatusYears) {
        const before = model.hiatusYears.filter((year) => year < missing).length;
        const y = top + (missing - before) * pitch;
        ctx.beginPath();
        ctx.moveTo(x, y - pitch * 0.35);
        ctx.lineTo(x + coreW, y + pitch * 0.35);
        ctx.lineTo(x, y + pitch * 0.35);
        ctx.closePath();
        ctx.fill();
      }
      // An ash fall is a datum even where that annual couplet is truncated by
      // a hiatus, so stamp every shared marker after the scars.
      ctx.fillStyle = ash;
      for (let year = markerInterval; year < years; year += markerInterval) {
        const before = model.hiatusYears.filter((missing) => missing < year).length;
        const y = top + (year - before) * pitch;
        ctx.fillRect(
          x - coreW * 0.04,
          y - Math.max(0.6, pitch * 0.18),
          coreW * 1.08,
          Math.max(1, pitch * 0.34),
        );
      }
      ctx.strokeStyle = casing;
      ctx.lineWidth = Math.max(0.7, coreW * 0.055);
      ctx.strokeRect(x, top, coreW, coreH);
    }
    ctx.restore();
  },
};
