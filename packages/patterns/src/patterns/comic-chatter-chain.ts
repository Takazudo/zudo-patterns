import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of horizontal chatter rows across the canvas at granularity 1.
  { type: 'slider', key: 'rows', label: 'Chain Rows', min: 2, max: 9, step: 1, defaultValue: 4 },
  // Bubbles linked per chain segment before a gap.
  { type: 'slider', key: 'linkLength', label: 'Link Length', min: 2, max: 6, step: 1, defaultValue: 3 },
  // Outline thickness as a fraction of bubble height.
  { type: 'slider', key: 'outline', label: 'Outline Weight', min: 0.02, max: 0.09, step: 0.005, defaultValue: 0.045 },
  // Vertical wobble of the chain, fraction of row height.
  { type: 'slider', key: 'wobble', label: 'Chain Wobble', min: 0, max: 0.4, step: 0.02, defaultValue: 0.18 },
  colorOffsetParam(),
  // Granularity divides row height: higher = smaller, denser chains.
  granularityParam({ label: 'Density' }),
];

/**
 * Comic Chatter Chain — small dialogue balloons linked left-to-right by short
 * connector necks into "chatter chains", each chain riding a wobbling row.
 * Balloons are STROKED only with open interiors so a photo shows through and
 * text can sit on top — the linked run evokes rapid back-and-forth comic banter.
 */
// scheme-mode: semantic — bg base, linked balloon outlines from fg pool
export const comicChatterChain: PatternGenerator = {
  name: 'comic-chatter-chain',
  displayName: 'Comic Chatter Chain',
  description: 'Linked dialogue balloons forming chatter chains along wobbling rows, open interiors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rows = getParam(options, paramDefs, 'rows');
    const linkLength = Math.round(getParam(options, paramDefs, 'linkLength'));
    const outline = getParam(options, paramDefs, 'outline');
    const wobble = getParam(options, paramDefs, 'wobble');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Row height drives the scale; divide by granularity (higher = denser).
    const rowH = Math.max(12, height / rows / granularity);
    const ry = rowH * 0.3;
    const rx = ry * 1.4;
    const step = rx * 2.15; // center-to-center spacing along a chain
    const nRows = Math.ceil(height / rowH) + 4;
    const start = Math.floor(rand() * fgColors.length);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, ry * 2 * outline);

    for (let row = -2; row < nRows; row++) {
      const cy = row * rowH + rowH / 2;
      if (cy < -rowH || cy > height + rowH) continue;
      // Phase + per-row color rotation; consume rand() unconditionally.
      const phase = rand() * Math.PI * 2;
      const startX = -step * (rand() * 1.5);
      let linkPos = 0;
      let segIdx = 0;
      let prev: { x: number; y: number } | null = null;

      for (let cx = startX; cx < width + step; cx += step) {
        const y = cy + Math.sin(cx / step + phase) * rowH * wobble;
        ctx.strokeStyle = fgColors[wrapIndex(start + row + segIdx, fgColors.length)];

        if (prev) {
          // Connector neck linking this balloon to the previous one.
          ctx.beginPath();
          ctx.moveTo(prev.x + rx * 0.7, prev.y);
          ctx.lineTo(cx - rx * 0.7, y);
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.ellipse(cx, y, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();

        prev = { x: cx, y };
        linkPos++;
        if (linkPos >= linkLength) {
          // Break the chain: skip a gap and rotate to the next segment color.
          linkPos = 0;
          segIdx++;
          prev = null;
          cx += step * 0.7;
        }
      }
    }
    ctx.lineCap = 'butt';
  },
};
