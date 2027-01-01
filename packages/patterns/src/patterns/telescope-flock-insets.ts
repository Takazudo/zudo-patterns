import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'zoomRatio', label: 'Zoom Ratio', min: 1.45, max: 2.65, step: 0.05, defaultValue: 2 },
  { type: 'slider', key: 'flockPitch', label: 'Flock Pitch', min: -26, max: 26, step: 1, defaultValue: 14 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const telescopeFlockInsets: PatternGenerator = {
  name: 'telescope-flock-insets',
  displayName: 'Telescope Flock Insets',
  description:
    'Paired telescope fields follow migrating geese. The smaller finder shows a loose chevron and the adjacent lens enlarges the very same birds, down to each bent wing.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const zoomRatio = getParam(options, paramDefs, 'zoomRatio');
    const flockPitch = getParam(options, paramDefs, 'flockPitch');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 265 / granularity);
    const halfX = width / (2 * unit),
      halfY = height / (2 * unit);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const thin = Math.max(0.68 / unit, 0.7);
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(thin, w);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };
    const oval = (c: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      fill(c);
    };
    const path = (...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    };

    const angle = (flockPitch * Math.PI) / 180;
    const phase = rand() * 100;
    for (let row = -Math.ceil(halfY / 100) - 1; row <= halfY / 100 + 1; row++) {
      const y = 100 * row;
      if (Math.abs(y) > halfY + 62) continue;
      const shift = phase - 50 + (row % 2) * 72;
      for (let col = -Math.ceil(halfX / 164) - 2; col <= halfX / 164 + 2; col++) {
        const x = col * 164 + shift;
        if (Math.abs(x) > halfX + 94) continue;
        const rng = place(col, row);
        const rim = color(row - col),
          sky = color(row + col + 2);
        const bank = (rng() - 0.5) * 0.4,
          leader = 8 + rng() * 7;
        const flock = Array.from({ length: rng() < 0.5 ? 5 : 7 }, (_, j) => ({
          x: leader - Math.ceil(j / 2) * 10,
          y: (j % 2 ? 1 : -1) * Math.ceil(j / 2) * 7,
          flap: rng() * 7 - 3,
          ink: j % 3 ? ink : rim,
        }));
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(bank);
        path(-49, -24, 25, -38, 25, 38, -49, 24);
        fill(lerpColor(bg, rim, 0.4));
        for (const large of [false, true]) {
          const radius = large ? 42 : 26;
          ctx.save();
          ctx.translate(large ? 31 : -46, 0);
          oval(ink, 0, 0, radius + 2);
          oval(rim, 0, 0, radius - 1);
          stroke(bg, 1.3);
          oval(lerpColor(bg, sky, 0.16), 0, 0, radius - 4);
          ctx.clip();
          for (const s of [-1, 1]) {
            path(0, s * radius, 0, s * (radius - 11));
            stroke(ink, 1.2);
            path(s * radius, 0, s * (radius - 11), 0);
            stroke(ink, 1.2);
          }
          ctx.rotate(angle);
          const scale = large ? zoomRatio : 1;
          ctx.scale(scale, scale);
          for (const bird of flock) {
            ctx.save();
            ctx.translate(bird.x, bird.y);
            // A banked silhouette seen from the side with the near wing doubled back.
            const f = bird.flap;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(-2, -5 + f, -7, -6 + f);
            ctx.lineTo(-3, -2 + f * 0.4);
            ctx.lineTo(-5, -2 + f * 0.4);
            ctx.lineTo(-2, 0);
            ctx.lineTo(-6, 1);
            ctx.lineTo(-2, 2);
            ctx.quadraticCurveTo(1, 3, 4, 0);
            ctx.lineTo(7, 0);
            ctx.quadraticCurveTo(5, -2, 4, -1);
            ctx.lineTo(1, 0);
            ctx.quadraticCurveTo(4, -4 - f * 0.55, 6, -4 - f);
            ctx.quadraticCurveTo(2, -5 - f, 0, 0);
            fill(bird.ink);
            if (large && unit > 0.65) {
              path(-2, 1, 0, 1);
              stroke(bg, 0.6);
            }
            ctx.restore();
          }
          ctx.restore();
        }
        if (unit > 0.56)
          for (let k = 0; k < 10; k++) {
            const a = k * 0.16 + 2.3;
            oval(bg, 31 + 40 * Math.cos(a), 40 * Math.sin(a), 0.7);
          }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
