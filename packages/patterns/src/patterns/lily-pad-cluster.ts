import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'jitter',
    label: 'Pad Jitter',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    key: 'sizeVary',
    label: 'Size Variation',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    key: 'notch',
    label: 'Pad Notch',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  colorOffsetParam(),
];

/**
 * Lily Pad Cluster — round lily pads floating on water, each with the
 * characteristic radial wedge-notch cut from the rim and a lighter vein fan.
 * Pads vary in size and overlap, drawn back-to-front (small/far first) for a
 * layered pond surface.
 */
// scheme-mode: semantic — bg water + lily pads from fg pool
export const lilyPadCluster: PatternGenerator = {
  name: 'lily-pad-cluster',
  displayName: 'Lily Pad Cluster',
  description: 'Floating notched lily pads with radial veins on a pond surface',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const jitter = getParam(options, paramDefs, 'jitter');
    const sizeVary = getParam(options, paramDefs, 'sizeVary');
    const notch = getParam(options, paramDefs, 'notch');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 4) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const baseR = cell * 0.42;

    type Pad = { x: number; y: number; r: number; rot: number; color: string };
    const pads: Pad[] = [];
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        const sz = 1 + (rand() * 2 - 1) * sizeVary;
        const rot = rand() * Math.PI * 2;
        const cIdx = Math.floor(rand() * fgColors.length);
        const x = c * cell + cell / 2 + jx;
        const y = r * cell + cell / 2 + jy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        pads.push({ x, y, r: baseR * sz, rot, color: fgColors[(cIdx + colorOffset) % fgColors.length] });
      }
    }
    // Back-to-front by size so larger pads sit on top.
    pads.sort((a, b) => a.r - b.r);

    for (const p of pads) {
      // Pad disk with a wedge notch (full disk when notch is 0).
      const gap = notch * Math.PI;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      if (gap > 0) {
        ctx.arc(p.x, p.y, p.r, p.rot + gap, p.rot - gap + Math.PI * 2);
        ctx.lineTo(p.x, p.y);
      } else {
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      }
      ctx.closePath();
      ctx.fill();

      // Rim shading.
      ctx.strokeStyle = darken(p.color, 0.6);
      ctx.lineWidth = Math.max(0.5, p.r * 0.06);
      ctx.stroke();

      // Radial vein fan from the notch center.
      ctx.strokeStyle = lighten(p.color, 0.3);
      ctx.lineWidth = Math.max(0.3, p.r * 0.03);
      const veins = 9;
      for (let k = 0; k <= veins; k++) {
        const a = p.rot + gap + (k / veins) * (Math.PI * 2 - gap * 2);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + Math.cos(a) * p.r * 0.92, p.y + Math.sin(a) * p.r * 0.92);
        ctx.stroke();
      }
    }
  },
};
