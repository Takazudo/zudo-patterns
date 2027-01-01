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
    key: 'twistWidth',
    label: 'Twist Width',
    min: 0.07,
    max: 0.16,
    step: 0.005,
    defaultValue: 0.12,
  },
  { type: 'slider', key: 'coilSpan', label: 'Coil Span', min: 0.24, max: 0.39, step: 0.01, defaultValue: 0.34 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const peelerPeelMobius: PatternGenerator = {
  name: 'peeler-peel-mobius',
  displayName: 'Peeler Peel Mobius',
  description:
    'A Y peeler feeds a continuous strip of rind through a sideways loop. A half twist exposes the pith and the two faces trade places at the crossing.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const twistWidth = getParam(options, paramDefs, 'twistWidth');
    const coilSpan = getParam(options, paramDefs, 'coilSpan');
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

    const unit = Math.max(53, (Math.min(width, height) * 0.41) / granularity);
    const angle = (rand() - 0.5) * 0.72;
    const visible = pictureTest(options, { unit, angle });
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const m = Math.ceil((height + width * Math.abs(Math.sin(angle))) / (2 * unit * 0.84)) + 1;
    const n = Math.ceil((width + height * Math.abs(Math.sin(angle))) / (2 * unit * 1.32)) + 1;
    for (let j = -m; j <= m; j++) {
      for (let i = -n; i <= n; i++) {
        const r = place(j, i);
        const x = i * 1.32 + (j % 2) * 0.66 + 0.11 * (r() - 0.5),
          y = 0.84 * j + 0.11 * (r() - 0.5);
        if (!visible(x, y, 0.86)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 0.46);
        if (r() < 0.5) ctx.rotate(Math.PI);
        const rind = pick(j + i),
          handle = pick(2 - i);
        const stroke = (c: string, w: number) => {
          ctx.strokeStyle = c;
          ctx.lineWidth = Math.max(0.8 / unit, w);
          ctx.stroke();
        };
        const fork = -coilSpan - 0.083;
        ctx.beginPath();
        ctx.moveTo(fork - 0.082, 0.32);
        ctx.lineTo(fork - 0.028, 0.024);
        stroke(ink, 0.105);
        stroke(handle, 0.067);
        ctx.beginPath();
        ctx.arc(fork - 0.082, 0.32, 0.018, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(fork - 0.1, -0.21);
        ctx.quadraticCurveTo(fork - 0.108, -0.035, fork - 0.028, 0.024);
        ctx.quadraticCurveTo(fork + 0.098, -0.021, fork + 0.119, -0.21);
        stroke(ink, 0.042);
        ctx.beginPath();
        ctx.moveTo(fork - 0.113, -0.185);
        ctx.lineTo(fork + 0.115, -0.185);
        stroke(ink, 0.065);
        stroke(bg, 0.022);
        const belly = 0.18 + 0.052 * r();
        const pith = lerpColor(bg, rind, 0.24);
        // Offset both sides along the normal to the figure eight. The width
        // vanishes at a half turn and the next run exposes the other face.
        const edge = (t: number, side: number) => {
          const dx = coilSpan * Math.cos(t),
            dy = 2 * belly * Math.cos(2 * t);
          const w = (side * twistWidth * 0.5 * Math.cos(t - Math.PI * 0.22)) / Math.hypot(dx, dy);
          return [0.084 + coilSpan * Math.sin(t) - dy * w, belly * Math.sin(2 * t) + dx * w];
        };
        function strip(a: number, b: number, c: string) {
          const steps = 24;
          ctx.beginPath();
          for (const side of [-1, 1])
            for (let k = 0; k <= steps; k++) {
              const t = a + (b - a) * (side === 1 ? 1 - k / steps : k / steps);
              const [x, y] = edge(t, side);
              ctx.lineTo(x, y);
            }
          ctx.closePath();
          ctx.fillStyle = c;
          ctx.fill();
          stroke(ink, 0.014);
          if (unit > 60) {
            ctx.beginPath();
            for (let k = 0; k <= steps; k++) {
              const [x, y] = edge(a + ((b - a) * k) / steps, 0.57);
              ctx.lineTo(x, y);
            }
            stroke(c === rind ? bg : rind, 0.011);
          }
        }
        ctx.beginPath();
        ctx.moveTo(fork, -0.18);
        ctx.quadraticCurveTo(fork + 0.07, -0.35, 0.084 - coilSpan, -0.04);
        stroke(ink, 0.11);
        stroke(rind, 0.082);
        const turn = Math.PI * 0.72;
        strip(turn, turn + Math.PI, pith);
        // Paint the upper crossing last, including the dark cut edge.
        strip(turn - Math.PI, turn, rind);
        for (let k = 0; k < 5; k++) {
          ctx.beginPath();
          ctx.ellipse(0.15 + r() * 0.33, 0.29 + r() * 0.08, 0.012, 0.025, r() * Math.PI, 0, Math.PI * 2);
          ctx.fillStyle = k % 2 ? rind : handle;
          ctx.fill();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
