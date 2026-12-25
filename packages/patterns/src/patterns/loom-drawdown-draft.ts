import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, lighten, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_THREADS = 48;
const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'shafts', label: 'Shafts', min: 3, max: 8, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'treadles', label: 'Treadles', min: 3, max: 8, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'threadingRepeat', label: 'Threading Repeat', min: 2, max: 12, step: 1, defaultValue: 6 },
  { type: 'select', key: 'tieUpMode', label: 'Tie-Up', options: [{ value: 0, label: 'Balanced' }, { value: 1, label: 'Advancing twill' }, { value: 2, label: 'Broken satin' }], defaultValue: 0 },
  { type: 'slider', key: 'floatLimit', label: 'Float Limit', min: 2, max: 8, step: 1, defaultValue: 4 },
];

export interface LoomDraftModel {
  threading: number[];
  treadling: number[];
  tieUp: boolean[][];
  drawdown: boolean[][];
}

export function buildLoomDraft(shaftsValue: number, treadlesValue: number, repeatValue: number, tieUpMode: number, floatLimitValue: number): LoomDraftModel {
  const shafts = Math.max(3, Math.min(8, Math.round(shaftsValue)));
  const treadles = Math.max(3, Math.min(8, Math.round(treadlesValue)));
  const repeat = Math.max(2, Math.min(12, Math.round(repeatValue)));
  const floatLimit = Math.max(2, Math.min(8, Math.round(floatLimitValue)));
  const count = Math.min(MAX_THREADS, Math.max(20, repeat * 4));
  const threading = Array.from({ length: count }, (_, i) => {
    const phase = i % repeat;
    return tieUpMode === 2 ? (phase * 2 + Math.floor(phase / 3)) % shafts : (phase + Math.floor(i / repeat)) % shafts;
  });
  const treadling = Array.from({ length: count }, (_, i) => {
    if (tieUpMode === 1) return (i + Math.floor(i / repeat) * 2) % treadles;
    if (tieUpMode === 2) return (i * 3 + (i % 4 === 0 ? 1 : 0)) % treadles;
    const cycle = i % (repeat * 2);
    return (cycle < repeat ? cycle : repeat * 2 - cycle - 1) % treadles;
  });
  const tieUp = Array.from({ length: treadles }, (_, treadle) =>
    Array.from({ length: shafts }, (_, shaft) => {
      if (tieUpMode === 1) return shaft === treadle % shafts || shaft === (treadle + 1) % shafts;
      if (tieUpMode === 2) return (shaft * 3 + treadle * 2) % shafts < Math.max(1, Math.floor(shafts / 2));
      return (shaft + treadle) % 2 === 0;
    }),
  );
  const drawdown = treadling.map((treadle) => {
    let run = 0;
    return threading.map((shaft, column) => {
      let raised = tieUp[treadle][shaft];
      run = raised ? run + 1 : 0;
      if (run > floatLimit) {
        raised = false;
        run = 0;
      }
      return raised;
    });
  });
  return { threading, treadling, tieUp, drawdown };
}

function gridCell(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, filled: boolean, ink: string, paper: string): void {
  ctx.fillStyle = filled ? ink : paper;
  ctx.fillRect(x, y, size, size);
  ctx.strokeStyle = withAlpha(ink, 0.24);
  ctx.lineWidth = Math.max(0.3, size * 0.035);
  ctx.strokeRect(x, y, size, size);
}

// scheme-mode: semantic — palette warp/weft, drafting paper, and loom-rule tones
export const loomDrawdownDraft: PatternGenerator = {
  name: 'loom-drawdown-draft',
  displayName: 'Loom Drawdown Draft',
  description: 'An adaptive weaving draft whose threading, tie-up, and treadling causally calculate the large drawdown field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const shafts = Math.round(getParam(options, paramDefs, 'shafts'));
    const treadles = Math.round(getParam(options, paramDefs, 'treadles'));
    const repeat = Math.round(getParam(options, paramDefs, 'threadingRepeat'));
    const mode = getParam(options, paramDefs, 'tieUpMode');
    const floatLimit = Math.round(getParam(options, paramDefs, 'floatLimit'));
    const model = buildLoomDraft(shafts, treadles, repeat, mode, floatLimit);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(granularity, granularity);
    const contextScale = Math.sqrt(granularity);
    const sceneW = (width / granularity) * contextScale;
    const sceneH = (height / granularity) * contextScale;
    const cols = model.threading.length;
    const rows = model.treadling.length;
    const headerCols = treadles;
    const headerRows = shafts;
    const cell = Math.max(1.2, Math.min(sceneW * 0.84 / (cols + headerCols), sceneH * 0.84 / (rows + headerRows)));
    const totalW = (cols + headerCols) * cell;
    const totalH = (rows + headerRows) * cell;
    const left = -totalW / 2;
    const top = -totalH / 2;
    const drawX = left + headerCols * cell;
    const drawY = top + headerRows * cell;
    const warp = fgColors[0];
    const weft = fgColors.length > 1 ? fgColors[1] : lighten(fgColors[0], 0.72);
    const paper = withAlpha(fgColors[2 % fgColors.length], 0.24);
    const rule = darken(fgColors[3 % fgColors.length], 0.25);

    // Threading plan (top-right): one shaft mark for each warp end.
    for (let column = 0; column < cols; column++) {
      for (let shaft = 0; shaft < shafts; shaft++) {
        gridCell(ctx, drawX + column * cell, top + shaft * cell, cell, model.threading[column] === shaft, warp, paper);
      }
    }
    // Tie-up (top-left): the actual shaft/treadle connection matrix.
    for (let treadle = 0; treadle < treadles; treadle++) {
      for (let shaft = 0; shaft < shafts; shaft++) {
        gridCell(ctx, left + treadle * cell, top + shaft * cell, cell, model.tieUp[treadle][shaft], rule, paper);
      }
    }
    // Treadling plan (bottom-left): one selected treadle per weft pick.
    for (let row = 0; row < rows; row++) {
      for (let treadle = 0; treadle < treadles; treadle++) {
        gridCell(ctx, left + treadle * cell, drawY + row * cell, cell, model.treadling[row] === treadle, weft, paper);
      }
    }
    // Drawdown is computed solely from the three plans above plus float binders.
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < cols; column++) {
        gridCell(ctx, drawX + column * cell, drawY + row * cell, cell, model.drawdown[row][column], warp, weft);
      }
    }
    ctx.strokeStyle = rule;
    ctx.lineWidth = Math.max(0.8, cell * 0.18);
    ctx.strokeRect(left, top, totalW, totalH);
    ctx.beginPath();
    ctx.moveTo(drawX, top);
    ctx.lineTo(drawX, top + totalH);
    ctx.moveTo(left, drawY);
    ctx.lineTo(left + totalW, drawY);
    ctx.stroke();
    ctx.restore();
  },
};
