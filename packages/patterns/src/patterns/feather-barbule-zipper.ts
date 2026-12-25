import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_FEATHERS = 80;
const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'barbSpacing', label: 'Barb Spacing', min: 4, max: 13, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'hookFrequency', label: 'Hook Frequency', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'vaneTaper', label: 'Vane Taper', min: 0.35, max: 0.9, step: 0.05, defaultValue: 0.68 },
  { type: 'slider', key: 'damagedGapRate', label: 'Damaged Gaps', min: 0, max: 0.35, step: 0.01, defaultValue: 0.04 },
];

export interface FeatherBarb {
  index: number;
  y: number;
  halfWidth: number;
  missing: boolean;
}

export interface FeatherZipperModel {
  barbs: FeatherBarb[];
  bridgePairs: Array<[number, number]>;
}

export function buildFeatherZipper(barbSpacing: number, hookFrequency: number, vaneTaper: number, damagedGapRate: number): FeatherZipperModel {
  const spacing = Math.max(4, Math.min(13, barbSpacing));
  const barbCount = Math.max(10, Math.min(34, Math.round(150 / spacing)));
  const hooks = Math.max(1, Math.min(6, Math.round(hookFrequency)));
  const damage = Math.max(0, Math.min(0.35, damagedGapRate));
  const barbs = Array.from({ length: barbCount }, (_, index) => {
    const t = index / Math.max(1, barbCount - 1);
    const taper = Math.sin(Math.PI * Math.pow(t, 0.84)) * (0.52 + vaneTaper * 0.48);
    const score = ((index * 47 + index * index * 19) % 101) / 101;
    return { index, y: t, halfWidth: Math.max(0.08, taper), missing: index > 1 && index < barbCount - 2 && score < damage };
  });
  const bridgePairs: Array<[number, number]> = [];
  for (let index = 0; index < barbs.length - 1; index++) {
    if (barbs[index].missing || barbs[index + 1].missing) continue;
    for (let hook = 0; hook < hooks; hook++) bridgePairs.push([index, hook]);
  }
  return { barbs, bridgePairs };
}

function drawFeather(ctx: CanvasRenderingContext2D, cx: number, top: number, featherHeight: number, featherWidth: number, model: FeatherZipperModel, hookFrequency: number, shaft: string, vane: string, hook: string): void {
  const bottom = top + featherHeight;
  ctx.strokeStyle = shaft;
  ctx.lineWidth = Math.max(1.2, featherWidth * 0.045);
  ctx.beginPath();
  ctx.moveTo(cx, bottom + featherHeight * 0.08);
  ctx.quadraticCurveTo(cx + featherWidth * 0.035, top + featherHeight * 0.55, cx, top);
  ctx.stroke();

  for (const barb of model.barbs) {
    if (barb.missing) continue;
    const y = top + barb.y * featherHeight;
    const width = featherWidth * barb.halfWidth;
    for (const side of [-1, 1]) {
      ctx.strokeStyle = vane;
      ctx.lineWidth = Math.max(0.65, featherWidth * 0.014);
      ctx.beginPath();
      ctx.moveTo(cx, y);
      ctx.quadraticCurveTo(cx + side * width * 0.55, y - featherHeight * 0.025, cx + side * width, y - featherHeight * 0.075);
      ctx.stroke();
    }
  }

  // Hooked barbules bridge each barb to its neighbor, creating the zipper.
  const hooks = Math.max(1, Math.round(hookFrequency));
  for (const [index, hookIndex] of model.bridgePairs) {
    const current = model.barbs[index];
    const next = model.barbs[index + 1];
    const fraction = (hookIndex + 1) / (hooks + 1);
    for (const side of [-1, 1]) {
      const x0 = cx + side * featherWidth * current.halfWidth * fraction;
      const y0 = top + current.y * featherHeight - featherHeight * 0.075 * fraction;
      const x1 = cx + side * featherWidth * next.halfWidth * Math.min(0.94, fraction + 0.09);
      const y1 = top + next.y * featherHeight - featherHeight * 0.075 * Math.min(0.94, fraction + 0.09);
      ctx.strokeStyle = hook;
      ctx.lineWidth = Math.max(0.45, featherWidth * 0.009);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(x1 - side * featherWidth * 0.055, y1 - featherHeight * 0.012, x1, y1);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x1, y1, Math.max(0.6, featherWidth * 0.014), Math.PI * (side > 0 ? 0.65 : 0.35), Math.PI * (side > 0 ? 1.75 : 1.25));
      ctx.stroke();
    }
  }
}

// scheme-mode: semantic — palette-derived rachis, vane barbs, and hooked barbule bridges
export const featherBarbuleZipper: PatternGenerator = {
  name: 'feather-barbule-zipper',
  displayName: 'Feather Barbule Zipper',
  description: 'Tapered feather vanes built from opposed barbs whose hooked barbules visibly zip neighboring strands together, with bounded damaged gaps.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const barbSpacing = getParam(options, paramDefs, 'barbSpacing');
    const hookFrequency = getParam(options, paramDefs, 'hookFrequency');
    const vaneTaper = getParam(options, paramDefs, 'vaneTaper');
    const damagedGapRate = getParam(options, paramDefs, 'damagedGapRate');
    const model = buildFeatherZipper(barbSpacing, hookFrequency, vaneTaper, damagedGapRate);
    const minDim = Math.max(1, Math.min(width, height));
    const tileW = Math.max(34, (minDim * 0.34) / granularity);
    const tileH = tileW * 1.38;
    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, tileH);
    const columns = Math.min(MAX_FEATHERS, Math.ceil(width / tileW) + 4);
    const rows = Math.min(MAX_FEATHERS, Math.ceil(height / tileH) + 4);
    const shaft = fgColors[0];
    const vane = fgColors[1 % fgColors.length];
    const hook = fgColors[2 % fgColors.length];

    for (let row = -2; row < rows - 2; row++) {
      for (let column = -2; column < columns - 2; column++) {
        const cx = column * tileW + ox + tileW / 2 + (row % 2) * tileW * 0.16;
        const top = row * tileH + oy - tileH * 0.04;
        ctx.save();
        ctx.globalAlpha = 0.9;
        drawFeather(ctx, cx, top, tileH * 0.84, tileW * 0.43, model, hookFrequency, shaft, vane, withAlpha(hook, 0.92));
        ctx.restore();
      }
    }
  },
};
