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
      if (unit > 0.85) disc(lerpColor(bg, tone, 0.25), x, y, size * 2.6);
      if (size > 3) {
        ctx.beginPath();
        for (let k = 0; k < 16; k++) {
          const angle = k * Math.PI / 8;
          const d = size * (k % 2 ? 0.76 : k % 4 ? 1.38 : 2.36);
          ctx.lineTo(x + Math.cos(angle) * d, y + Math.sin(angle) * d);
        }
        ctx.closePath();
        ctx.fillStyle = tone;
        ctx.fill();
      }
      disc(tone, x, y, size);
      if (unit > 0.85) disc(bg, x, y, size * 0.42);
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
        if (unit > 0.85) for (let k = 0; k < 11; k++) {
          const dust = place(i, j, k);
          const px = dust() * 184 - 92;
          const py = dust() * 120 - 60;
          if (k < 2 && Math.abs(py) > 38) star(px, py, 3.2, link);
          else disc(link, px, py, dust() * 1.3 + 0.55);
        }
        ctx.rotate(tilt);
        for (const side of [-1, 1]) {
          const radius = 35 + side * split;
          const color = paint(i + 2 * j + (side > 0 ? 1 : 0));
          ctx.save();
          ctx.scale(-side, 1);
          ctx.translate(-rimGap / 2 - radius, 0);
          const glow = lerpColor(bg, color, 0.19);
          disc(glow, 0, 0, radius + 5);
          disc(bg, 0, 0, radius - 6);
          arc(radius - 3, 0, 2 * Math.PI, color, 2);
          for (let k = 0; k < count; k++) {
            const a = k * step;
            arc(radius, a - step * 0.27, a + step * 0.27, color, 4.4);
            const bend = a + 0.25 * side;
            line(lerpColor(bg, color, 0.4), 2.4, Math.cos(bend) * 9, Math.sin(bend) * 9,
              Math.cos(a) * (radius - 4), Math.sin(a) * (radius - 4));
          }
          disc(color, 0, 0, 10);
          disc(bg, 0, 0, 6);
          disc(edge, 0, 0, 2.7);
          // The only point shared with the bridge is the inward-facing rim pad.
          const direction = r() > 0.5 ? 1 : -1;
          let lastX = radius;
          let lastY = 0;
          for (let k = 1; k <= 4; k++) {
            const a = direction * (0.54 * k + r() * 0.26);
            const d = radius * (k % 2 ? 0.52 : 0.8);
            const px = d * Math.cos(a);
            const py = d * Math.sin(a);
            line(edge, 2.5, lastX, lastY, px, py);
            star(px, py, k % 2 ? 2.6 : 4.1, edge);
            lastX = px;
            lastY = py;
          }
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
