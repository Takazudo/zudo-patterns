import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

export interface MonkeyFistSegment {
  axis: 0 | 1 | 2;
  wrap: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  depth: number;
  cutaway: boolean;
}

export interface MonkeyFistModel {
  segments: MonkeyFistSegment[];
  crossingOrder: Array<0 | 1 | 2>;
}

export function buildMonkeyFistModel(wrapCount: number, cutawayAmount: number): MonkeyFistModel {
  const wraps = Math.max(3, Math.min(6, Math.round(wrapCount)));
  const cutaway = Math.max(0, Math.min(0.72, cutawayAmount));
  const segments: MonkeyFistSegment[] = [];
  const samples = 72;
  const project = (x: number, y: number, z: number): [number, number] => [
    x + z * 0.34,
    y - z * 0.24,
  ];

  for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
    for (let wrap = 0; wrap < wraps; wrap += 1) {
      const offset = (wrap - (wraps - 1) / 2) * (0.72 / wraps);
      const radius = 0.78 - Math.abs(offset) * 0.1;
      for (let sample = 0; sample < samples; sample += 1) {
        const a = (sample / samples) * Math.PI * 2;
        const b = ((sample + 1) / samples) * Math.PI * 2;
        const point = (angle: number): [number, number, number] => {
          const c = Math.cos(angle) * radius;
          const s = Math.sin(angle) * radius;
          if (axis === 0) return [offset, c, s];
          if (axis === 1) return [c, offset, s];
          return [c, s, offset];
        };
        const [x1, y1, z1] = point(a);
        const [x2, y2, z2] = point(b);
        const [px1, py1] = project(x1, y1, z1);
        const [px2, py2] = project(x2, y2, z2);
        const depth = (z1 + z2) / 2 + axis * 0.0001;
        const radial = Math.hypot((px1 + px2) / 2, (py1 + py2) / 2);
        segments.push({
          axis,
          wrap,
          x1: px1,
          y1: py1,
          x2: px2,
          y2: py2,
          depth,
          cutaway: cutaway > 0 && depth > 0.18 && radial < 0.78 && px1 > 0.05 - cutaway,
        });
      }
    }
  }

  segments.sort((a, b) => a.depth - b.depth || a.axis - b.axis || a.wrap - b.wrap);
  const crossingOrder = Array.from(
    { length: wraps * 3 },
    (_, index) => ((index + Math.floor(index / wraps)) % 3) as 0 | 1 | 2,
  );
  return { segments, crossingOrder };
}

const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'wrapCount', label: 'Wrap Count', min: 3, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'coreSize', label: 'Core Size', min: 0.28, max: 0.7, step: 0.02, defaultValue: 0.46 },
  { type: 'slider', key: 'strandWidth', label: 'Strand Width', min: 0.035, max: 0.12, step: 0.005, defaultValue: 0.068 },
  { type: 'slider', key: 'cutawayAmount', label: 'Cutaway Amount', min: 0, max: 0.72, step: 0.04, defaultValue: 0.28 },
];

// scheme-mode: semantic — core and three orthogonal cord bundles use the foreground pool
export const monkeyFistCutaway: PatternGenerator = {
  name: 'monkey-fist-cutaway',
  displayName: 'Monkey Fist Cutaway',
  description: 'A depth-sorted three-axis monkey-fist knot opens a cutaway through its wrapped cord shell to expose the weighted core and crossing topology.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const wrapCount = getParam(options, paramDefs, 'wrapCount');
    const coreSize = getParam(options, paramDefs, 'coreSize');
    const strandWidth = getParam(options, paramDefs, 'strandWidth');
    const cutawayAmount = getParam(options, paramDefs, 'cutawayAmount');
    const model = buildMonkeyFistModel(wrapCount, cutawayAmount);
    const knotCount = width > height * 1.45 ? 2 : 1;
    const sceneWidth = width / granularity;
    const sceneHeight = height / granularity;
    const sceneX = (width - sceneWidth) / 2;
    const sceneY = (height - sceneHeight) / 2;
    const cellWidth = sceneWidth / knotCount;
    const scale = Math.min(cellWidth * 0.43, sceneHeight * 0.42);

    for (let knot = 0; knot < knotCount; knot += 1) {
      const cx = sceneX + cellWidth * (knot + 0.5);
      const cy = sceneY + sceneHeight * 0.52;
      const coreRadius = scale * coreSize;
      const coreColor = fgColors[(knot + 1) % fgColors.length];
      const gradient = ctx.createRadialGradient(cx - coreRadius * 0.3, cy - coreRadius * 0.35, coreRadius * 0.08, cx, cy, coreRadius);
      gradient.addColorStop(0, withAlpha(coreColor, 0.92));
      gradient.addColorStop(1, darken(coreColor, 0.62));
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
      ctx.fill();

      const lineWidth = Math.max(1.2, scale * strandWidth);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      for (const segment of model.segments) {
        if (segment.cutaway) continue;
        const color = fgColors[(segment.axis + knot) % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cx + segment.x1 * scale, cy + segment.y1 * scale);
        ctx.lineTo(cx + segment.x2 * scale, cy + segment.y2 * scale);
        ctx.strokeStyle = bg;
        ctx.lineWidth = lineWidth * 1.62;
        ctx.stroke();
        ctx.strokeStyle = segment.depth > 0 ? color : darken(color, 0.48);
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      }

      ctx.strokeStyle = withAlpha(fgColors[(knot + 2) % fgColors.length], 0.78);
      ctx.lineWidth = Math.max(1, lineWidth * 0.24);
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius, -0.9, 1.25);
      ctx.stroke();
    }
  },
};
