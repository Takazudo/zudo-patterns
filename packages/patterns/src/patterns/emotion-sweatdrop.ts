import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Density of emotion marks per unit area at granularity 1.
  { type: 'slider', key: 'density', label: 'Mark Density', min: 5, max: 30, step: 1, defaultValue: 14 },
  // Base drop height in px.
  { type: 'slider', key: 'dropSize', label: 'Drop Size', min: 8, max: 32, step: 1, defaultValue: 18 },
  // Fraction of marks that are sweat-drops vs. anger/pop emotion marks (0 = all marks, 1 = all drops).
  { type: 'slider', key: 'dropRatio', label: 'Drop Ratio', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  colorOffsetParam(),
  // Count-based pattern: granularity multiplies the mark count by g².
  granularityParam({ label: 'Mark Density (Granularity)' }),
];

/**
 * Emotion Sweatdrop (汗だく) — a scatter of manga emotion emanata: teardrop
 * sweat beads paired with little three-stroke pop / anger marks. Marks tilt and
 * vary in size and thin toward the canvas center so the field frames a subject
 * rather than covering it.
 */
// scheme-mode: semantic — bg + fg-colored emotion marks
export const emotionSweatdrop: PatternGenerator = {
  name: 'emotion-sweatdrop',
  displayName: 'Emotion Sweatdrop',
  description: 'Field of manga sweat-drop and pop emotion marks framing open space',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const dropSize = getParam(options, paramDefs, 'dropSize');
    const dropRatio = getParam(options, paramDefs, 'dropRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const base = (density * (width + 4) * (height + 4)) / (minDim * minDim);
    const count = Math.max(4, Math.floor(base * granularity * granularity));
    const size = dropSize / granularity;

    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.sqrt(cx * cx + cy * cy);

    type Mark = { x: number; y: number; h: number; rot: number; isDrop: boolean; color: string };
    const marks: Mark[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + 4) - 2;
      const y = rand() * (height + 4) - 2;
      const v = rand();
      const tilt = (rand() - 0.5) * 0.9;
      const kind = rand();
      const colorPick = Math.floor(rand() * fgColors.length);
      const dist = Math.hypot(x - cx, y - cy) / maxDist;
      const centerFade = 0.4 + 0.6 * dist;
      const h = size * (0.6 + v * 0.7) * centerFade;
      const color = fgColors[(colorPick + colorOffset) % fgColors.length];
      marks.push({ x, y, h, rot: tilt, isDrop: kind < dropRatio, color });
    }

    marks.sort((a, b) => a.h - b.h);

    const drawDrop = (x: number, y: number, h: number, rot: number) => {
      // Classic teardrop: pointed top, round bottom bulb.
      const w = h * 0.62;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.moveTo(0, -h / 2);
      ctx.bezierCurveTo(w * 0.55, -h * 0.05, w * 0.55, h * 0.4, 0, h / 2);
      ctx.bezierCurveTo(-w * 0.55, h * 0.4, -w * 0.55, -h * 0.05, 0, -h / 2);
      ctx.closePath();
      ctx.fill();
    };

    const drawPop = (x: number, y: number, h: number, rot: number, color: string) => {
      // Three-stroke "pop / anger" emanata radiating from a point.
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, h * 0.12);
      ctx.lineCap = 'round';
      for (let k = 0; k < 3; k++) {
        const a = -Math.PI / 2 + (k - 1) * 0.7;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * h * 0.18, Math.sin(a) * h * 0.18);
        ctx.lineTo(Math.cos(a) * h * 0.55, Math.sin(a) * h * 0.55);
        ctx.stroke();
      }
    };

    for (const m of marks) {
      if (m.h <= 0.6) continue;
      ctx.fillStyle = m.color;
      if (m.isDrop) {
        drawDrop(m.x, m.y, m.h, m.rot);
        ctx.restore();
      } else {
        drawPop(m.x, m.y, m.h, m.rot, m.color);
        ctx.restore();
      }
    }
  },
};
