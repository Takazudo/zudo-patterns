import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rimGap', label: 'Rim Gap', min: 5, max: 26, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'spokeCount', label: 'Spoke Count', min: 5, max: 12, step: 1, defaultValue: 8 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const clutchPlateConstellation: PatternGenerator = {
  name: 'clutch-plate-constellation',
  displayName: 'Clutch Plate Constellation',
  description: 'Pairs of luminous clutch plates engage along a shared line of centres. Star paths hop between the facing rim pads and scatter back through the spokes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rimGap = getParam(options, paramDefs, 'rimGap');
    const spokeCount = getParam(options, paramDefs, 'spokeCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.72, Math.min(width, height) / 356 / granularity);
    const halfW = width / (2 * unit);
    const halfH = height / (2 * unit);
    const place = forkPlaces(rand);
    const layout = forkRand(rand);
    const dark = darken(bg, 0);
    const fallBack = contrastRatio(bg, dark) >= 4.5 ? dark : lighten(bg, 1);
    const ink = fgColors.reduce((best, c) => contrastRatio(bg, c) > contrastRatio(bg, best) ? c : best, bg);
    const edge = contrastRatio(bg, ink) >= 3 ? ink : fallBack;
    const paints = fgColors.map(c => contrastRatio(bg, c) < 1.65 ? lerpColor(c, edge, 0.54) : c);
    const paint = (index: number) => paints[wrapIndex(index, paints.length)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const line = (color: string, weight: number, ...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      stroke(color, weight);
    };
    const disc = (color: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const stroke = (color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9 / unit, weight);
      ctx.stroke();
    };

    const drift = (layout() - 0.5) * 100;
    const turn = (layout() - 0.5) * 0.24;
    const cols = Math.ceil(halfW / 192) + 2;
    const rows = Math.ceil(halfH / 130) + 1;
    const count = Math.round(spokeCount);
    const step = Math.PI * 2 / count;
    const arc = (r: number, start: number, end: number, tone: string, w: number) => {
      ctx.beginPath();
      ctx.arc(0, 0, r, start, end);
      stroke(tone, w);
    };
    const star = (x: number, y: number, size: number, tone: string) => {
      if (size > 3) {
        ctx.beginPath();
        for (let k = 0; k < 16; k++) {
          const angle = k * Math.PI / 8;
          const d = size * (k % 2 ? 0.73 : k % 4 ? 1.12 : 2.45);
          ctx.lineTo(x + Math.cos(angle) * d, y + Math.sin(angle) * d);
        }
        ctx.closePath();
        ctx.fillStyle = tone;
        ctx.fill();
      }
      disc(tone, x, y, size);
    };
    for (let j = -rows; j <= rows; j++) {
      const y = j * 130;
      if (Math.abs(y) > halfH + 73) continue;
      for (let i = -cols; i <= cols; i++) {
        const x = i * 192 + drift + (place(j)() - 0.5) * 173;
        if (Math.abs(x) > halfW + 98) continue;
        const r = place(i, j);
        const tilt = turn + (r() - 0.5) * 0.84;
        const split = (r() - 0.5) * 10;
        const link = paint(i + 2 * j + 2);
        ctx.save();
        ctx.translate(x, y);
        for (let k = 0; k < 11; k++) {
          const dust = place(i, j, k);
          const px = dust() * 184 - 92;
          const py = dust() * 120 - 60;
          if (k < 2 && Math.abs(py) > 38) star(px, py, 3.6, link);
          else disc(link, px, py, dust() * 1.3 + 0.55);
        }
        ctx.rotate(tilt);
        for (const side of [-1, 1]) {
          const radius = 35 + side * split;
          const color = paint(i + 2 * j + (side > 0 ? 1 : 0));
          ctx.save();
          ctx.scale(-side, 1);
          ctx.translate(-rimGap / 2 - radius, 0);
          // A dark or light enamel field separates the luminous map from its rim.
          const field = lerpColor(edge, color, 0.22);
          disc(lerpColor(bg, color, 0.24), 0, 0, radius + 4);
          disc(field, 0, 0, radius - 4);
          arc(radius - 5, 0, 2 * Math.PI, field, 2);
          for (let k = 0; k < count; k++) {
            const a = k * step;
            arc(radius, a - step * 0.3, a + step * 0.3, color, 4.8);
            const bend = a + 0.09 * side;
            line(lerpColor(field, bg, 0.46), 2.2,
              Math.cos(bend) * (radius - 11), Math.sin(bend) * (radius - 11),
              Math.cos(a) * (radius - 4), Math.sin(a) * (radius - 4));
          }
          // A branching asterism reaches just one pad. Keep the brightest
          // stars inside the clear centre, even on the smallest plate.
          const direction = r() > 0.5 ? 1 : -1;
          const pivot = (r() - 0.5) * radius * 0.26;
          const north = -direction * radius * (0.32 + r() * 0.14);
          const south = direction * radius * (0.32 + r() * 0.13);
          const inner = radius * 0.38;
          const outer = -radius * 0.45;
          line(bg, 2.3, radius - 4, 0, inner, north, pivot, 2, outer, south);
          line(bg, 1.9, outer, north * 0.8, pivot, 2);
          if (r() < 0.5) line(bg, 1.9, inner, south, outer, south);
          else line(bg, 1.9, inner, south, inner, north);
          star(inner, north, 4.2, bg);
          star(outer, south, 3.8, bg);
          star(pivot, 2, 2.9, bg);
          star(outer, north * 0.8, 2.5, bg);
          star(inner, south, 2.1, bg);
          ctx.restore();
        }
        line(link, 4, -rimGap / 2, 0, rimGap / 2, 0);
        for (const side of [-1, 1]) star(side * rimGap / 2, 0, 3, edge);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
