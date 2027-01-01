import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dividerTilt',
    label: 'Divider Tilt',
    min: 0.05,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.16,
  },
  { type: 'slider', key: 'shadowReach', label: 'Shadow Reach', min: 0.48, max: 1, step: 0.02, defaultValue: 0.86 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const bentoShadowBoxes: PatternGenerator = {
  name: 'bento-shadow-boxes',
  displayName: 'Bento Shadow Boxes',
  description:
    'Chopsticks cast twin shadows across sloping comic panels in a bento box. Little silhouettes made from the lunch act out a chase from one compartment to the next.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dividerTilt = getParam(options, paramDefs, 'dividerTilt');
    const shadowReach = getParam(options, paramDefs, 'shadowReach');
    const granularity = getParam(options, paramDefs, 'granularity');
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(bg, strongest) >= 3
        ? strongest
        : contrastRatio(bg, darken(bg, 0)) > 4
          ? darken(bg, 0.16)
          : lighten(bg, 0.9);
    const colors = fgColors.map((c) => (contrastRatio(bg, c) > 1.65 ? c : lerpColor(c, ink, 0.68)));
    const pick = (n: number) => colors[wrapIndex(n, colors.length)];
    const place = forkPlaces(forkRand(rand));
    ctx.save();
    ctx.translate(width / 2, height / 2);

    const unit = Math.max(60, (Math.min(width, height) * 0.375) / granularity);
    const visible = pictureTest(options, { unit });
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const n = Math.ceil(width / (2 * unit * 1.57)) + 1,
      m = Math.ceil(height / (2 * unit)) + 1;
    const phase = rand() * 6.28;
    const oval = (x: number, y: number, a: number, b: number, angle: number, c: string) => {
      ctx.beginPath();
      ctx.ellipse(x, y, a, b, angle, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    };
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(0.72 / unit, w);
      ctx.stroke();
    };
    for (let row = -m; row <= m; row++) {
      const slide = 0.53 * Math.sin(phase + row * 2.17);
      for (let col = -n; col <= n; col++) {
        const x = col * 1.57 + slide;
        if (!visible(x, row, 1)) continue;
        const r = place(row, col);
        ctx.save();
        ctx.translate(x, row);
        ctx.rotate(0.13 * (r() - 0.5));
        const lacquer = pick(row - col),
          accent = pick(col + 3);
        ctx.beginPath();
        ctx.roundRect(-0.74, -0.447, 1.48, 0.894, 0.096);
        ctx.fillStyle = ink;
        ctx.fill();
        stroke(ink, 0.056);
        stroke(lacquer, 0.032);
        const slope = (r() < 0.5 ? 1 : -1) * dividerTilt;
        const split = 0.11 * (r() - 0.5);
        const cuts = [-0.7, -0.22 + split, 0.22 + split, 0.7];
        const tilt = [0, slope, -slope, 0];
        const chase = r() < 0.5 ? 1 : -1;
        ctx.scale(chase, 1);
        const rise = 0.43 + r() * 0.19;
        const chick = r() < 0.42;
        // The same pair projects through all three clipped panels. The sticks
        // themselves sit one ledge higher on the left edge of the tray.
        for (let p = 0; p < 3; p++) {
          ctx.save();
          ctx.beginPath();
          for (const [side, t] of [
            [p, -1],
            [p + 1, -1],
            [p + 1, 1],
            [p, 1],
          ]) {
            ctx.lineTo(cuts[side] + t * tilt[side] * 0.57 + (side === p ? 0.018 : -0.018), t * 0.389);
          }
          ctx.closePath();
          ctx.clip();
          const ground = lerpColor(bg, p === 1 ? accent : lacquer, p === 1 ? 0.35 : 0.14);
          ctx.fillStyle = ground;
          ctx.fillRect(-0.72, -0.4, 1.44, 0.8);
          const mid = (cuts[p] + cuts[p + 1]) / 2;
          const high = 0.24 - r() * 0.18;
          for (let k = 0; k < 10; k++) {
            const a = (2 * Math.PI * k) / 10;
            ctx.beginPath();
            ctx.moveTo(mid + 0.19 * Math.cos(a), high + 0.18 * Math.sin(a));
            ctx.lineTo(mid + 0.64 * Math.cos(a), high + 0.65 * Math.sin(a));
            stroke(bg, 0.015);
          }
          for (const a of [-0.038, 0.038]) {
            ctx.beginPath();
            ctx.moveTo(-0.73, -0.35 + a);
            ctx.lineTo(-0.73 + 1.47 * shadowReach, -0.35 + a + rise * shadowReach);
            stroke(ink, 0.045);
          }
          // The rice rabbit leaps, a pickled plum rolls, a sausage octopus follows.
          ctx.translate(mid, high);
          ctx.rotate((r() - 0.5) * 0.67);
          if (p === 1) {
            oval(0, 0, 0.135, 0.135, 0, ink);
            oval(0, 0, 0.096, 0.096, 0, accent);
            oval(0.037, -0.05, 0.032, 0.015, 0.34, bg);
            ctx.beginPath();
            ctx.moveTo(-0.12, -0.12);
            ctx.lineTo(-0.21, -0.19);
            stroke(ink, 0.023);
          } else if (p === 0 && chick) {
            // A chick cut from rolled egg occasionally leads the chase.
            oval(-0.024, 0.015, 0.15, 0.116, 0.16, ink);
            oval(0.044, -0.092, 0.097, 0.106, 0, ink);
            oval(0.091, -0.106, 0.016, 0.016, 0, bg);
            oval(-0.067, 0.017, 0.068, 0.029, 0.38, ground);
            ctx.beginPath();
            ctx.moveTo(0.12, -0.107);
            ctx.lineTo(0.194, -0.071);
            ctx.lineTo(0.122, -0.05);
            ctx.fillStyle = ink;
            ctx.fill();
            for (const u of [-0.07, 0.035]) {
              ctx.beginPath();
              ctx.moveTo(u, 0.076);
              ctx.lineTo(u + 0.015, 0.158);
              ctx.lineTo(u + 0.066, 0.161);
              stroke(ink, 0.025);
            }
          } else if (p === 0) {
            oval(-0.034, 0.02, 0.148, 0.115, 0, ink);
            oval(0.062, -0.072, 0.098, 0.095, 0, ink);
            oval(-0.023, -0.187, 0.038, 0.135, -0.75, ink);
            oval(0.049, -0.202, 0.037, 0.132, -0.3, ink);
            oval(-0.18, 0.011, 0.051, 0.05, 0, ink);
            oval(0.102, 0.085, 0.092, 0.036, 0.27, ink);
            oval(0.087, -0.085, 0.018, 0.018, 0, bg);
            oval(-0.035, -0.202, 0.012, 0.067, -0.75, bg);
          } else {
            oval(0, -0.045, 0.13, 0.158, 0, ink);
            for (let t = -2; t <= 2; t++) {
              ctx.beginPath();
              ctx.moveTo(t * 0.038, 0.019);
              ctx.quadraticCurveTo(t * 0.046, 0.217, t * 0.091, 0.132 + 0.02 * Math.cos(t * 2));
              stroke(ink, 0.042);
            }
            oval(0.056, -0.073, 0.018, 0.018, 0, bg);
            oval(-0.056, -0.073, 0.018, 0.018, 0, bg);
            oval(0, -0.016, 0.031, 0.017, 0, bg);
          }
          ctx.restore();
        }
        for (const a of [-0.04, 0.04]) {
          ctx.beginPath();
          ctx.moveTo(-0.79, -0.441 + a);
          ctx.lineTo(-0.13, -0.267 + a * 0.75);
          stroke(ink, 0.061);
          stroke(bg, 0.037);
          stroke(lacquer, 0.016);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
