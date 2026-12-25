import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.05,
    defaultValue: 0.1,
  },
  {
    // Total span of the # motif as a fraction of cell size — controls how wide/tall the hash looks.
    key: 'motifSpan',
    label: 'Motif Span',
    type: 'slider',
    min: 0.35,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.65,
    advanced: true,
  },
  {
    // Parallel-bar separation as a fraction of motif span — controls how far apart the bar pairs are.
    key: 'barOffsetRatio',
    label: 'Bar Separation',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.2,
    advanced: true,
  },
];

/**
 * Hashtag-grid — a regular grid of # (hash/pound) motifs.
 * Each cell draws two horizontal and two vertical parallel bars forming a # shape.
 */
// scheme-mode: semantic
export const hashtagGrid: PatternGenerator = {
  name: 'hashtag-grid',
  displayName: 'Hashtag Grid',
  description: 'Grid of hash/pound sign motifs — two parallel lines in each direction',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const lineFrac = getParam(options, paramDefs, 'lineWidth');
    const motifSpan = getParam(options, paramDefs, 'motifSpan');
    const barOffsetRatio = getParam(options, paramDefs, 'barOffsetRatio');

    // ~10 tiles across at g=1
    const cell = (Math.max(width, height) / 10) * g;
    const barSpan = cell * motifSpan; // total span of the # motif inside cell
    const barOffset = barSpan * barOffsetRatio; // how far each parallel bar is from center
    const strokeW = Math.max(1, cell * lineFrac);

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineCap = 'butt';
    ctx.lineWidth = strokeW;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const half = barSpan / 2;

        ctx.strokeStyle = fgColors[wrapIndex(row + col * 3, fgColors.length)];

        // Two horizontal lines
        ctx.beginPath();
        ctx.moveTo(cx - half, cy - barOffset);
        ctx.lineTo(cx + half, cy - barOffset);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx - half, cy + barOffset);
        ctx.lineTo(cx + half, cy + barOffset);
        ctx.stroke();

        // Two vertical lines
        ctx.beginPath();
        ctx.moveTo(cx - barOffset, cy - half);
        ctx.lineTo(cx - barOffset, cy + half);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx + barOffset, cy - half);
        ctx.lineTo(cx + barOffset, cy + half);
        ctx.stroke();
      }
    }
  },
};
