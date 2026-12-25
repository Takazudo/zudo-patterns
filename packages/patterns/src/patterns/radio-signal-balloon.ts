import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Cell size at granularity 1 — sets the bubble footprint.
  { type: 'slider', key: 'cellSize', label: 'Bubble Size', min: 36, max: 130, step: 1, defaultValue: 74 },
  // Number of jagged steps along each side of the squared bubble (digital edge).
  { type: 'slider', key: 'jags', label: 'Edge Jaggedness', min: 2, max: 7, step: 1, defaultValue: 4 },
  // Jag depth as a fraction of body size (how far the electronic edge steps in/out).
  { type: 'slider', key: 'jagDepth', label: 'Jag Depth', min: 0.04, max: 0.2, step: 0.01, defaultValue: 0.1 },
  // Outline stroke width in px (interior open).
  { type: 'slider', key: 'lineWidth', label: 'Outline Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  colorOffsetParam(),
  granularityParam({ label: 'Bubble Density' }),
];

/**
 * Radio Signal Balloon — squared, jagged "electronic" speech bubbles for a
 * radio / broadcast / robotic voice. Each balloon is a rectangular body whose
 * edges step in and out in a digital zig-zag, finished with a lightning-bolt
 * tail. The interior is left OPEN (stroked only) so photo + text read through.
 */
// scheme-mode: semantic — bg base, fg-colored jagged outlines + bolt tails
export const radioSignalBalloon: PatternGenerator = {
  name: 'radio-signal-balloon',
  displayName: 'Radio Signal Balloon',
  description: 'Squared jagged electronic bubbles with lightning-bolt tails; open interior',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const jags = Math.round(getParam(options, paramDefs, 'jags'));
    const jagDepth = getParam(options, paramDefs, 'jagDepth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    // Tiling: divide cell by granularity (higher = smaller, denser bubbles).
    const cell = Math.max(18, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineJoin = 'miter';
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const flip = rand() < 0.5 ? 1 : -1;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const sizeJit = 0.88 + rand() * 0.18;

        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const half = cell * 0.32 * sizeJit;
        const depth = half * 2 * jagDepth;

        ctx.strokeStyle = fgColors[(colorIdx + colorOffset) % fgColors.length];
        ctx.lineWidth = lineWidth;

        // Walk the four sides; each side steps in/out as a digital zig-zag so the
        // box reads as an electronic / static-edged transmission balloon.
        const corners = [
          [cx - half, cy - half],
          [cx + half, cy - half],
          [cx + half, cy + half],
          [cx - half, cy + half],
        ];
        ctx.beginPath();
        ctx.moveTo(corners[0][0], corners[0][1]);
        for (let s = 0; s < 4; s++) {
          const [x0, y0] = corners[s];
          const [x1, y1] = corners[(s + 1) % 4];
          // Inward normal direction for this side (alternating step sign).
          const nx = (cx - (x0 + x1) / 2);
          const ny = (cy - (y0 + y1) / 2);
          const nlen = Math.hypot(nx, ny) || 1;
          const ux = nx / nlen;
          const uy = ny / nlen;
          const segs = jags;
          for (let j = 1; j <= segs; j++) {
            const t = j / segs;
            const stepSign = j % 2 === 0 ? 1 : -1;
            const bx = x0 + (x1 - x0) * t;
            const by = y0 + (y1 - y0) * t;
            const off = j < segs ? stepSign * flip * depth : 0;
            ctx.lineTo(bx + ux * off, by + uy * off);
          }
        }
        ctx.closePath();
        ctx.stroke();

        // Lightning-bolt tail descending from the bottom edge.
        const tx = cx + half * 0.2;
        const ty = cy + half;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx + depth * 1.4, ty + half * 0.4);
        ctx.lineTo(tx - depth * 0.8, ty + half * 0.55);
        ctx.lineTo(tx + depth * 0.6, ty + half * 1.0);
        ctx.stroke();
      }
    }
  },
};
