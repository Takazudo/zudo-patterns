import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, lighten, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

export interface RusticatedArcadeLayout {
  span: number;
  radius: number;
  springY: number;
  courseYs: number[];
  voussoirAngles: Array<[number, number]>;
}

export function buildRusticatedArcadeLayout(
  span: number,
  height: number,
  voussoirCount: number,
  courseHeight: number,
): RusticatedArcadeLayout {
  const safeSpan = Math.max(24, span);
  const radius = safeSpan * 0.34;
  const springY = height * 0.58;
  const pitch = Math.max(6, courseHeight);
  const courses = Math.max(3, Math.ceil(height / pitch) + 4);
  const phase = height / 2 - Math.round(height / 2 / pitch) * pitch;
  const wedges = Math.max(5, Math.min(21, Math.round(voussoirCount)));
  return {
    span: safeSpan,
    radius,
    springY,
    courseYs: Array.from({ length: courses + 1 }, (_, index) => (index - 2) * pitch + phase),
    voussoirAngles: Array.from({ length: wedges }, (_, index) => [
      Math.PI + (index / wedges) * Math.PI,
      Math.PI + ((index + 1) / wedges) * Math.PI,
    ]),
  };
}

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'archSpan', label: 'Arch Span', min: 0.28, max: 0.72, step: 0.02, defaultValue: 0.48 },
  { type: 'slider', key: 'voussoirCount', label: 'Voussoir Count', min: 7, max: 21, step: 2, defaultValue: 13 },
  { type: 'slider', key: 'rusticationDepth', label: 'Rustication Depth', min: 0.04, max: 0.24, step: 0.02, defaultValue: 0.12 },
  { type: 'slider', key: 'courseHeight', label: 'Course Height', min: 0.07, max: 0.2, step: 0.01, defaultValue: 0.12 },
  { type: 'slider', key: 'keystoneScale', label: 'Keystone Scale', min: 0.8, max: 1.8, step: 0.05, defaultValue: 1.1 },
];

// scheme-mode: minimal-2 — monochrome masonry relief derives highlights and recesses from one foreground
export const rusticatedArchMasonry: PatternGenerator = {
  name: 'rusticated-arch-masonry',
  displayName: 'Rusticated Arch Masonry',
  description: 'A monochrome rusticated arcade carries continuous horizontal courses through its piers, radial voussoirs, recessed joints, and projecting keystones.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const archSpan = getParam(options, paramDefs, 'archSpan');
    const voussoirCount = getParam(options, paramDefs, 'voussoirCount');
    const rusticationDepth = getParam(options, paramDefs, 'rusticationDepth');
    const courseHeight = getParam(options, paramDefs, 'courseHeight');
    const keystoneScale = getParam(options, paramDefs, 'keystoneScale');
    const span = Math.min(width, height) * archSpan / granularity;
    const coursePx = Math.max(5, span * courseHeight);
    const sceneHeight = height / granularity;
    const sceneY = (height - sceneHeight) / 2;
    const layout = buildRusticatedArcadeLayout(span, sceneHeight, voussoirCount, coursePx);
    const { ox } = centeredGridOrigin(width, height, span);
    const columns = Math.ceil(width / span) + 4;
    const stone = fgColors[0];
    const recess = darken(stone, 0.58);
    const highlight = lighten(stone, 0.28);

    ctx.fillStyle = withAlpha(stone, 0.42);
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = recess;
    ctx.lineWidth = Math.max(1, coursePx * rusticationDepth);
    for (const courseY of layout.courseYs) {
      const y = sceneY + courseY;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
      ctx.strokeStyle = withAlpha(highlight, 0.6);
      ctx.lineWidth = Math.max(0.7, coursePx * 0.045);
      ctx.beginPath();
      ctx.moveTo(0, y + coursePx * rusticationDepth * 0.55);
      ctx.lineTo(width, y + coursePx * rusticationDepth * 0.55);
      ctx.stroke();
      ctx.strokeStyle = recess;
      ctx.lineWidth = Math.max(1, coursePx * rusticationDepth);
    }

    for (let column = -2; column < columns; column += 1) {
      const cx = column * span + ox + span / 2;
      if (cx < -span || cx > width + span) continue;
      const cy = sceneY + layout.springY;
      const inner = layout.radius;
      const outer = inner + span * 0.16;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(cx - inner, sceneY + sceneHeight);
      ctx.lineTo(cx - inner, cy);
      ctx.arc(cx, cy, inner, Math.PI, Math.PI * 2);
      ctx.lineTo(cx + inner, sceneY + sceneHeight);
      ctx.closePath();
      ctx.fill();

      for (let index = 0; index < layout.voussoirAngles.length; index += 1) {
        const [a0, a1] = layout.voussoirAngles[index];
        ctx.fillStyle = index === Math.floor(layout.voussoirAngles.length / 2) ? highlight : stone;
        ctx.strokeStyle = recess;
        ctx.lineWidth = Math.max(1, outer * rusticationDepth * 0.12);
        ctx.beginPath();
        ctx.arc(cx, cy, outer, a0, a1);
        ctx.arc(cx, cy, inner, a1, a0, true);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      const keyWidth = span * 0.1 * keystoneScale;
      const keyTop = cy - outer - span * 0.045 * keystoneScale;
      const keyBottom = cy - inner + span * 0.025;
      ctx.fillStyle = highlight;
      ctx.strokeStyle = recess;
      ctx.lineWidth = Math.max(1, coursePx * rusticationDepth * 0.6);
      ctx.beginPath();
      ctx.moveTo(cx - keyWidth * 0.62, keyTop);
      ctx.lineTo(cx + keyWidth * 0.62, keyTop);
      ctx.lineTo(cx + keyWidth * 0.42, keyBottom);
      ctx.lineTo(cx - keyWidth * 0.42, keyBottom);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  },
};
