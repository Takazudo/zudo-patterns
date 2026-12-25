import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'blockCount',
    label: 'Block Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'busWidth',
    label: 'Bus Width',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
];

// scheme-mode: indexed
export const chipDieMap: PatternGenerator = {
  name: 'chip-die-map',
  displayName: 'Microchip Die Map',
  description: 'A top-down silicon die floorplan, rectangular functional blocks packed tight and stitched by bus channels, the orderly geometry of a microprocessor layout.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const blockCount = Math.round(getParam(options, paramDefs, 'blockCount'));
    const busW = getParam(options, paramDefs, 'busWidth') * granularity;

    // Build a recursive floorplan partition
    interface Rect { x: number; y: number; w: number; h: number; depth: number }

    function splitRect(rect: Rect, rects: Rect[]): void {
      const { x, y, w, h, depth } = rect;
      const minSize = busW * 4;
      if (depth >= blockCount || w < minSize * 2 || h < minSize * 2) {
        rects.push(rect);
        return;
      }
      // Consume rand unconditionally
      const splitH = rand() < 0.5;
      const splitPos = rand();

      if (splitH) {
        const sw = Math.max(minSize, Math.floor((w - busW) * (0.3 + splitPos * 0.4)));
        splitRect({ x, y, w: sw, h, depth: depth + 1 }, rects);
        splitRect({ x: x + sw + busW, y, w: w - sw - busW, h, depth: depth + 1 }, rects);
      } else {
        const sh = Math.max(minSize, Math.floor((h - busW) * (0.3 + splitPos * 0.4)));
        splitRect({ x, y, w, h: sh, depth: depth + 1 }, rects);
        splitRect({ x, y: y + sh + busW, w, h: h - sh - busW, depth: depth + 1 }, rects);
      }
    }

    const rects: Rect[] = [];
    const margin = busW;
    splitRect({ x: margin, y: margin, w: width - margin * 2, h: height - margin * 2, depth: 0 }, rects);

    // Draw blocks with indexed colors
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const color = fgColors[i % fgColors.length];
      ctx.fillStyle = color;
      ctx.fillRect(r.x, r.y, r.w, r.h);

      // Inner border highlight
      ctx.strokeStyle = bg;
      ctx.lineWidth = Math.max(1, busW * 0.3);
      ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);

      // Pin dots along edges
      const dotR = Math.max(1.5, busW * 0.25);
      const pinColor = bg;
      ctx.fillStyle = pinColor;
      const pinStep = Math.max(dotR * 4, 10);
      // top/bottom pins
      for (let px = r.x + pinStep; px < r.x + r.w - dotR; px += pinStep) {
        const useTop = rand() < 0.5;
        const useBot = rand() < 0.5;
        if (useTop) { ctx.beginPath(); ctx.arc(px, r.y + dotR + 1, dotR, 0, Math.PI * 2); ctx.fill(); }
        if (useBot) { ctx.beginPath(); ctx.arc(px, r.y + r.h - dotR - 1, dotR, 0, Math.PI * 2); ctx.fill(); }
      }
      // left/right pins
      for (let py = r.y + pinStep; py < r.y + r.h - dotR; py += pinStep) {
        const useLeft = rand() < 0.5;
        const useRight = rand() < 0.5;
        if (useLeft) { ctx.beginPath(); ctx.arc(r.x + dotR + 1, py, dotR, 0, Math.PI * 2); ctx.fill(); }
        if (useRight) { ctx.beginPath(); ctx.arc(r.x + r.w - dotR - 1, py, dotR, 0, Math.PI * 2); ctx.fill(); }
      }
    }

    // Draw bus channel grid lines
    ctx.strokeStyle = bg;
    ctx.lineWidth = Math.max(1, busW * 0.5);
    ctx.strokeRect(margin / 2, margin / 2, width - margin, height - margin);
  },
};
