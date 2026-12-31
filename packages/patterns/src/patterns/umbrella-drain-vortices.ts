import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'twist', label: 'Twist', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'drainReach', label: 'Drain Reach', min: 16, max: 38, step: 1, defaultValue: 28 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const umbrellaDrainVortices: PatternGenerator = {
  name: 'umbrella-drain-vortices',
  displayName: 'Umbrella Drain Vortices',
  description:
    'Upside-down umbrellas ripple in puddles between cobbles. Only the reflected ribs bend into the spiral currents around each little drain grate.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const twist = getParam(options, paramDefs, 'twist');
    const drainReach = getParam(options, paramDefs, 'drainReach');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand),
      at = forkPlaces(rand);
    const strongest = contrastingColor(bg, fgColors, 22);
    const ink = contrastRatio(bg, strongest) > 2.5 ? strongest : contrastingColor(bg, ['#111111', '#ffffff'], 4.5);
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 1.35);
    const pick = (i: number) => colors[wrapIndex(i, colors.length)] ?? ink;
    const faint = lerpColor(bg, ink, 0.18),
      stone = lerpColor(bg, ink, 0.06);
    // One hundred drawing units span a motif. Keep its silhouette on tiny canvases.
    const scale = Math.max(
      0.57,
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.4) / 100) / granularity,
    );
    const X = width / (2 * scale),
      Y = height / (2 * scale);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const fine = scale > 1;
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(w, 0.72 / scale);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };
    const rect = (x: number, y: number, w: number, h: number, c: string, r = 0) => {
      ctx.fillStyle = c;
      if (!r) {
        ctx.fillRect(x, y, w, h);
        return;
      }
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
    };
    const dot = (x: number, y: number, r: number, c: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      fill(c);
    };
    const line = (c: string, w: number, ...p: number[]) => {
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      stroke(c, w);
    };

    // The cobble joints stay straight even beside a drain. Only the puddle is warped.
    // At thumbnail scale the whole reflected hem is only about 36 px wide.
    // Keep each rib, panel and eddy, sampling the short arcs less densely.
    const hemSteps = fine ? 24 : 8;
    const ribSteps = fine ? 32 : 12;
    const swirlSteps = fine ? 54 : 24;
    const pitch = 87,
      shift = plan() * 98;
    for (let row = Math.ceil((-Y - 45) / pitch); row * pitch < Y + 45; row++) {
      const y = row * pitch;
      for (let j = -1; j <= 1; j++) {
        const offset = ((row + j) % 2) * 21;
        for (let x = Math.floor((-X - offset) / 42) * 42 + offset; x < X; x += 42) {
          rect(x + 1, y + j * 29 - 14, 40, 27, faint, 5);
          rect(x + 3, y + j * 29 - 12, 36, 23, stone, 4);
        }
      }
      const origin = shift + at(row)() * 61;
      for (let i = Math.ceil((-X - origin - 55) / 103); i * 103 + origin < X + 55; i++) {
        const r = at(i, row),
          coat = pick(i - row),
          water = pick(i + row + 1);
        ctx.save();
        ctx.translate(i * 103 + origin, y);
        ctx.scale(r() < 0.5 ? -1 : 1, 1);
        ctx.rotate((r() - 0.5) * 0.22);
        ctx.beginPath();
        ctx.moveTo(-40, -21);
        ctx.bezierCurveTo(-32, -41, 8, -49, 24, -31);
        ctx.bezierCurveTo(53, -30, 61, 18, 34, 25);
        ctx.bezierCurveTo(15, 44, -6, 33, -25, 37);
        ctx.bezierCurveTo(-47, 33, -55, 2, -40, -21);
        fill(lerpColor(bg, water, 0.24));
        stroke(bg, 2);
        ctx.clip();
        const dx = 23 - 9 * r(),
          dy = 8 + 7 * r(),
          side = r() < 0.5 ? 1 : -1;
        function warp(x: number, y: number): [number, number] {
          const u = x - dx, v = y - dy;
          const angle = side * twist * Math.exp((-1.7 * Math.sqrt(u * u + v * v)) / drainReach);
          const c = Math.cos(angle), s = Math.sin(angle);
          return [dx + u * c - v * s, dy + u * s + v * c];
        }
        // Inverted hook and shaft. The ribs converge on a reflected ferrule.
        ctx.beginPath();
        ctx.moveTo(-10, 22);
        ctx.lineTo(-10, -24);
        ctx.bezierCurveTo(-10, -36, -26, -35, -23, -23);
        stroke(ink, 3.6);
        const panels = r() < 0.5 ? 5 : 6;
        for (let n = 0; n < panels; n++) {
          ctx.beginPath();
          for (let j = 0; j <= hemSteps; j++) {
            const t = j / hemSteps,
              theta = Math.PI * (1 - (n + t) / panels);
            const p = warp(-10 + 32 * Math.cos(theta), -7 + 31 * Math.sin(theta));
            if (j === 0) ctx.moveTo(...p);
            else ctx.lineTo(...p);
          }
          for (let j = hemSteps; j >= 0; j--) {
            const t = j / hemSteps;
            const u = (n + t) / panels;
            ctx.lineTo(...warp(-10 - 32 * Math.cos(Math.PI * u), -7 + 4 * Math.sin(t * Math.PI)));
          }
          ctx.closePath();
          fill(n % 2 === 0 ? coat : bg);
          stroke(ink, 1.45);
        }
        for (let n = 1; n < panels; n++) {
          const x = -10 - 32 * Math.cos((Math.PI * n) / panels);
          ctx.beginPath();
          for (let j = 0; j <= ribSteps; j++) {
            const t = j / ribSteps;
            const p = warp(x * (1 - t) - 10 * t, -7 + 31 * t);
            if (j === 0) ctx.moveTo(...p);
            else ctx.lineTo(...p);
          }
          stroke(ink, 1.5);
        }
        const [tipX, tipY] = warp(-10, 24);
        line(ink, 2.5, tipX, tipY, tipX, tipY + 4);
        for (let j = 0; j < 3; j++) {
          ctx.beginPath();
          for (let k = 0; k <= swirlSteps; k++) {
            const rad = 7 + (k / swirlSteps) * 25.92,
              angle = (j * Math.PI * 2) / 3 + side * twist * (1 - k / swirlSteps);
            ctx.lineTo(dx + rad * Math.cos(angle), dy + rad * Math.sin(angle));
          }
          stroke(j === 1 ? water : bg, 1.7);
        }
        dot(dx, dy, 9, ink);
        for (let k = -1; k <= 1; k++) line(bg, 1.8, dx - 5, dy + 4 * k, dx + 5, dy + 4 * k);
        if (fine)
          for (let k = 0; k < 4; k++) {
            ctx.beginPath();
            ctx.ellipse(-38 + r() * 70, -34 + r() * 65, 4, 1.4, 0, 0, Math.PI * 2);
            stroke(bg, 0.9);
          }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
