import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'forkAngle', label: 'Fork Angle', min: 29, max: 54, step: 1, defaultValue: 41 },
  { type: 'slider', key: 'valveWidth', label: 'Valve Width', min: 8, max: 17, step: 1, defaultValue: 13 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const reedValveOrchard: PatternGenerator = {
  name: 'reed-valve-orchard',
  displayName: 'Reed Valve Orchard',
  description: 'Branch pipes divide twice in shortening pairs, each bringing sap to a fruit with a hinged reed pointing against its twin.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const forkAngle = getParam(options, paramDefs, 'forkAngle');
    const valveWidth = getParam(options, paramDefs, 'valveWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.53, Math.min(width, height) / 231 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(rand);
    const scene = forkRand(rand);
    const best = contrastingColor(bg, fgColors, Infinity);
    const ink = contrastRatio(bg, best) >= 2.5 ? best : contrastingColor(bg, ['#000000', '#ffffff'], Infinity);
    const colors = fgColors.map(c => contrastRatio(c, bg) < 1.55 ? lerpColor(c, ink, 0.56) : c);
    const paint = (i: number) => colors[wrapIndex(i, colors.length)];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const stroke = (color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(weight, 0.76 / unit);
      ctx.stroke();
    };
    const fill = (color: string, rim?: string, weight = 1) => {
      ctx.fillStyle = color;
      ctx.fill();
      if (rim) stroke(rim, weight);
    };
    const oval = (x: number, y: number, rx: number, ry: number, turn: number, color: string, rim?: string) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, turn, 0, 2 * Math.PI);
      fill(color, rim);
    };

    const shift = scene() * 17 + 11;
    const lean = (scene() - 0.5) * 0.16;
    const span = forkAngle * Math.PI / 180;
    const pitch = 42 + 166 * Math.sin(span);
    const row = 81 + 84 * Math.cos(span);
    const cols = Math.ceil(hx / pitch) + 1;
    const rows = Math.ceil(hy / row) + 1;
    for (let j = -rows; j <= rows; j++) {
      const phase = (place(j)() - 0.5) * pitch;
      for (let i = -cols; i <= cols; i++) {
        const r = place(i, j);
        const x = i * pitch + phase;
        const y = j * row + shift + (r() - 0.5) * 13;
        if (Math.abs(x) > hx + 105 || Math.abs(y) > hy + 115) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(lean + (r() - 0.5) * 0.29);
        const wood = paint(i - j);
        const brass = lerpColor(ink, bg, 0.32);
        const long = r() > 0.5;
        const first = r() > 0.5 ? 1 : -1;
        const fruit = (cx: number, cy: number, side: number) => {
          const local = forkRand(r);
          const skin = paint(Math.floor(local() * colors.length));
          ctx.save();
          ctx.translate(cx, cy);
          ctx.scale(side * first, long ? 1.07 : 0.92);
          oval(6, -15, 9, 4, -0.44, wood, ink);
          if (local() > 0.55) oval(-5, -14, 7, 3, 0.53, skin, ink);
          ctx.beginPath();
          ctx.moveTo(0, -10);
          ctx.bezierCurveTo(-18, -17, -17, 16, 0, 13);
          ctx.bezierCurveTo(16, 16, 19, -16, 0, -10);
          fill(skin, ink, 1.4);
          oval(0, 1, 10.9, 9.5, 0, bg);
          // The stop sits on the exhaust side, opposite the hinge.
          ctx.beginPath();
          ctx.moveTo(-8, -6);
          ctx.lineTo(-8 + valveWidth, 1);
          ctx.lineTo(-8, 8);
          ctx.closePath();
          fill(ink);
          ctx.beginPath();
          ctx.moveTo(9, -4);
          ctx.lineTo(9, 6);
          stroke(ink, 2.2);
          oval(-8, -6, 2.6, 2.6, 0, brass, ink);
          ctx.restore();
        };
        const branch = (ax: number, ay: number, length: number, level: number) => {
          for (const side of [-1, 1]) {
            const bx = ax + side * length * Math.sin(span);
            const by = ay - length * Math.cos(span) * (0.94 + r() * 0.12);
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.lineTo(bx, by - 6);
            stroke(ink, level ? 8 : 6);
            stroke(level ? wood : brass, level ? 5 : 3);
            stroke(bg, 1);
            if (level) branch(bx, by - 6, length * 0.49, level - 1);
            else fruit(bx, by - 15, side);
          }
          oval(ax, ay, 4.6, 4.6, 0, bg, ink);
          oval(ax, ay, 2.4, 2.4, 0, wood);
        };
        ctx.beginPath();
        ctx.moveTo(0, 18);
        ctx.lineTo(0, 46);
        stroke(ink, 9);
        stroke(brass, 5);
        for (const side of [-1, 1]) {
          oval(side * 14, 36, 16, 6, side * -0.42, wood, ink);
          oval(side * 10, 40, 10, 0.9, side * -0.42, bg);
        }
        oval(0, 47, 11, 3, 0, ink);
        branch(0, 23, 57, 1);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
