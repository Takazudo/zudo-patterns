import type { ParamDef, PatternGenerator, PatternOptions, SelectParamDef } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TURN_OPTIONS: SelectParamDef['options'] = [
  { value: 0, label: 'Forward' },
  { value: 1, label: 'Reversal' },
  { value: 2, label: 'Chevron' },
];
const THREAD_OPTIONS: SelectParamDef['options'] = [
  { value: 0, label: 'S Threaded' },
  { value: 1, label: 'Z Threaded' },
  { value: 2, label: 'Alternating' },
];

export interface TabletBandCell {
  card: number;
  row: number;
  orientation: number;
  diagonal: -1 | 1;
  hole: number;
}

export interface TabletWeavingSimulation {
  cells: TabletBandCell[];
  finalOrientations: number[];
  turns: Array<-1 | 1>;
}

export function simulateTabletWeaving(
  cardCount: number,
  turnSequence: number,
  holeThreading: number,
  rows: number,
): TabletWeavingSimulation {
  const cards = Math.max(3, Math.min(16, Math.round(cardCount)));
  const rowCount = Math.max(2, Math.min(48, Math.round(rows)));
  const orientations = Array.from({ length: cards }, (_, card) => card % 4);
  const cells: TabletBandCell[] = [];
  const turns: Array<-1 | 1> = [];
  for (let row = 0; row < rowCount; row += 1) {
    const turn: -1 | 1 = turnSequence === 1
      ? (Math.floor(row / 4) % 2 === 0 ? 1 : -1)
      : turnSequence === 2
        ? (row % 8 < 4 ? 1 : -1)
        : 1;
    turns.push(turn);
    for (let card = 0; card < cards; card += 1) {
      orientations[card] = (orientations[card] + turn + 4) % 4;
      const threading: -1 | 1 = holeThreading === 0 ? 1 : holeThreading === 1 ? -1 : card % 2 === 0 ? 1 : -1;
      cells.push({
        card,
        row,
        orientation: orientations[card],
        diagonal: (turn * threading) as -1 | 1,
        hole: orientations[card],
      });
    }
  }
  return { cells, finalOrientations: orientations, turns };
}

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'cardCount', label: 'Card Count', min: 4, max: 14, step: 1, defaultValue: 8 },
  { type: 'select', key: 'turnSequence', label: 'Turn Sequence', options: TURN_OPTIONS, defaultValue: 0 },
  { type: 'select', key: 'holeThreading', label: 'Hole Threading', options: THREAD_OPTIONS, defaultValue: 2 },
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 0.38, max: 0.78, step: 0.02, defaultValue: 0.58 },
  { type: 'slider', key: 'floatLength', label: 'Float Length', min: 0.45, max: 0.94, step: 0.03, defaultValue: 0.78 },
];

// scheme-mode: semantic — card holes, shared warp paths, and woven band use the foreground pool
export const tabletWeavingCards: PatternGenerator = {
  name: 'tablet-weaving-cards',
  displayName: 'Tablet Weaving Cards',
  description: 'Four-hole weaving tablets feed their visible warp threads into a band whose diagonal structure flips causally with the cards’ turning sequence.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const cardCount = Math.round(getParam(options, paramDefs, 'cardCount'));
    const turnSequence = getParam(options, paramDefs, 'turnSequence');
    const holeThreading = getParam(options, paramDefs, 'holeThreading');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const floatLength = getParam(options, paramDefs, 'floatLength');
    const rows = 16;
    const simulation = simulateTabletWeaving(cardCount, turnSequence, holeThreading, rows);
    const sceneWidth = width / granularity;
    const sceneHeight = height / granularity;
    const sceneY = (height - sceneHeight) / 2;
    const span = Math.min(sceneWidth * 0.9, sceneHeight * 1.3) * bandWidth;
    const left = (width - span) / 2;
    const cardY = sceneY + sceneHeight * 0.18;
    const cardSize = Math.min(span / cardCount * 0.78, sceneHeight * 0.15);
    const bandTop = cardY + cardSize * 1.35;
    const bandBottom = sceneY + sceneHeight * 0.93;
    const column = span / cardCount;
    const rowHeight = (bandBottom - bandTop) / rows;

    for (let card = 0; card < cardCount; card += 1) {
      const cx = left + (card + 0.5) * column;
      const angle = (simulation.finalOrientations[card] * Math.PI) / 2 + Math.PI / 4;
      ctx.save();
      ctx.translate(cx, cardY);
      ctx.rotate(angle);
      ctx.fillStyle = withAlpha(fgColors[(card + 2) % fgColors.length], 0.3);
      ctx.strokeStyle = fgColors[card % fgColors.length];
      ctx.lineWidth = Math.max(1, cardSize * 0.045);
      ctx.fillRect(-cardSize / 2, -cardSize / 2, cardSize, cardSize);
      ctx.strokeRect(-cardSize / 2, -cardSize / 2, cardSize, cardSize);
      for (let hole = 0; hole < 4; hole += 1) {
        const hx = hole % 2 === 0 ? -cardSize * 0.28 : cardSize * 0.28;
        const hy = hole < 2 ? -cardSize * 0.28 : cardSize * 0.28;
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(hx, hy, cardSize * 0.075, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      const threadColor = fgColors[card % fgColors.length];
      ctx.strokeStyle = threadColor;
      ctx.lineWidth = Math.max(1, column * 0.08);
      ctx.beginPath();
      ctx.moveTo(cx, cardY + cardSize * 0.3);
      ctx.bezierCurveTo(cx + column * 0.24, cardY + cardSize * 0.75, cx - column * 0.22, bandTop - rowHeight, cx, bandTop);
      ctx.stroke();
    }

    ctx.fillStyle = withAlpha(darken(fgColors[0], 0.58), 0.28);
    ctx.fillRect(left, bandTop, span, bandBottom - bandTop);
    ctx.lineCap = 'round';
    for (const cell of simulation.cells) {
      const x0 = left + cell.card * column;
      const y0 = bandTop + cell.row * rowHeight;
      const padX = column * (1 - floatLength) * 0.5;
      const xa = cell.diagonal > 0 ? x0 + padX : x0 + column - padX;
      const xb = cell.diagonal > 0 ? x0 + column - padX : x0 + padX;
      ctx.strokeStyle = fgColors[(cell.card + cell.hole) % fgColors.length];
      ctx.lineWidth = Math.max(1, Math.min(column, rowHeight) * 0.34);
      ctx.beginPath();
      ctx.moveTo(xa, y0 + rowHeight * 0.13);
      ctx.lineTo(xb, y0 + rowHeight * 0.87);
      ctx.stroke();
    }
  },
};
