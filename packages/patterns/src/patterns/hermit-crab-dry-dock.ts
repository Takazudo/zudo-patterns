import {
  contrastRatio,
  darken,
  lighten,
  lerpColor,
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shellLift', label: 'Shell Lift', min: 14, max: 32, step: 1, defaultValue: 24 },
  { type: 'slider', key: 'dockDepth', label: 'Dock Depth', min: 7, max: 19, step: 1, defaultValue: 13 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const hermitCrabDryDock: PatternGenerator = {
  name: 'hermit-crab-dry-dock',
  displayName: 'Hermit Crab Dry Dock',
  description:
    'A floating cutaway dock cradles a small hermit crab while a pulley lifts its empty spiral house off twin repair chocks.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shellLift = getParam(options, paramDefs, 'shellLift');
    const dockDepth = getParam(options, paramDefs, 'dockDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    // The centre stays fixed. Enlarge both sides and granularity equally (mul).
    const unit = Math.hypot(
      0.38,
      Math.min(Math.sqrt((width * height) / 18), Math.min(width, height) / 3) / 100 / granularity,
    );
    const w = width / (2 * unit),
      h = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(strongest, bg) >= 3
        ? strongest
        : contrastRatio(bg, darken(bg, 0.15)) > 3
          ? darken(bg, 0.15)
          : lighten(bg, 0.92);
    const wash = lerpColor(bg, ink, 0.19);
    const color = (n: number) => {
      const c = fgColors[wrapIndex(n, fgColors.length)];
      return c === ink || contrastRatio(c, bg) < 1.55 ? lerpColor(bg, ink, 0.55) : c;
    };
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const paint = (fill: string, edge: string, t: number) => {
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (edge) {
        ctx.strokeStyle = edge;
        ctx.lineWidth = Math.max(0.75 / unit, t);
        ctx.stroke();
      }
    };
    const oval = (x: number, y: number, rx: number, ry: number, fill: string, edge = '', t = 1.4, angle = 0) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
      paint(fill, edge, t);
    };
    type Segment =
      [number, number] | [number, number, number, number] | [number, number, number, number, number, number];
    const path = (fill: string, edge: string, t: number, x: number, y: number, ...parts: Segment[]) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (const p of parts) {
        if (p.length === 2) ctx.lineTo(...p);
        else if (p.length === 4) ctx.quadraticCurveTo(...p);
        else ctx.bezierCurveTo(...p);
      }
      if (fill) ctx.closePath();
      paint(fill, edge, t);
    };

    for (let j = Math.floor(-h / 113); j <= Math.ceil(h / 113); j++) {
      const shift = place(j)() * 125;
      for (let i = Math.floor((-w - shift) / 125); i <= Math.ceil((w - shift) / 125); i++) {
        const r = place(i, j),
          deck = color(i + j),
          shell = color(Math.floor(r() * 10)),
          d = dockDepth;
        ctx.save();
        ctx.translate(125 * i + shift, j * 113 + r() * 9 - 5);
        if (r() < 0.5) ctx.scale(-1, 1);
        // Three faces of a pontoon, cut through the foam-filled compartments.
        path(wash, ink, 1.8, -53, 20, [-35, 8], [55, 8], [39, 20]);
        path(ink, ink, 2, -53, 20, [39, 20], [39, 20 + d], [-53, 20 + d]);
        path(deck, ink, 1.5, 39, 20, [55, 8], [55, 8 + d], [39, 20 + d]);
        for (let k = 0; k < 6; k++) oval(-45 + 15 * k, 20 + d / 2, 5, d * 0.32, bg);
        for (let k = 0; k < 3; k++)
          path('', deck, 2, -57 + k * 39, 27 + d, [-50 + k * 39, 21 + d, -38 + k * 39, 33 + d, -26 + k * 39, 27 + d]);
        for (const x of [3, 30]) path(deck, ink, 1.6, x - 6, 15, [x, 3], [x + 6, 15]);
        // Rig, cargo and claw action vary independently. Leave room above the shell
        // for the sling even at full lift.
        const rig = Math.floor(r() * 3),
          cargo = Math.floor(r() * 3),
          action = Math.floor(r() * 3);
        const hook = rig === 1 ? 10 : 16;
        if (rig === 0) {
          path('', ink, 4, 47, 10, [47, -49], [hook, -49]);
          path('', ink, 1.6, 48, -26, [27, -49]);
        } else if (rig === 1) {
          path('', ink, 4, 49, 11, [hook, -49]);
          path('', ink, 1.8, 54, 11, [42, -39], [hook, -49]);
          oval(43, -37, 4, 4, deck, ink);
        } else {
          path('', ink, 3.6, -49, 14, [-49, -49], [48, -49], [48, 10]);
          path(deck, ink, 1.7, -39, -54, [27, -54], [27, -46], [-39, -46]);
          for (let k = -32; k <= 21; k += 11) path('', ink, 1.6, k, -53, [k + 5, -47]);
        }
        oval(hook, -49, 5, 5, bg, ink, 2);
        const lift = 2 - shellLift;
        path('', ink, 1.8, hook, -49, [hook, lift]);
        ctx.save();
        ctx.translate(hook, lift);
        ctx.rotate(0.24 * r() - 0.12);
        if (cargo === 0) {
          path(shell, ink, 1.8, -19, 12, [-20, -24, 12, -26, 19, -7], [25, 9, 14, 12, 3, 11]);
          path('', ink, 2.3, -18, 8, [-16, -15, 9, -20, 11, -6], [13, 6, -5, 7, -3, 3], [-4, -4, 5, -6, 4, -1]);
        } else if (cargo === 1) {
          // A turret shell with stepped whorls.
          path(
            shell,
            ink,
            1.8,
            -17,
            12,
            [-15, -5],
            [-7, -11],
            [0, -10],
            [4, -16],
            [11, -13],
            [23, -15],
            [15, -3],
            [16, 3],
            [7, 5],
            [2, 11],
          );
          for (let k = 0; k < 3; k++)
            path('', ink, 2, -7 + k * 7, -9 - k * 2, [2 + k * 6, -5 - k * 2, 3 + k * 5, 8 - k * 5]);
        } else {
          path(
            shell,
            ink,
            2,
            -15,
            11,
            [-21, -4, -8, -9, -6, -15],
            [1, -10],
            [10, -15],
            [12, -7],
            [21, -7],
            [17, 2],
            [21, 7],
            [3, 12],
          );
          path('', ink, 2, -9, 6, [-12, -11, 12, -10, 12, 0], [12, 9, -3, 9, -1, 1], [0, -3, 6, -3, 6, 1]);
        }
        oval(-8, 10, 11, 4.5, ink, bg, 1.4, -0.15);
        ctx.restore();
        ctx.translate(-27, 4);
        for (const side of [-1, 1]) {
          for (let k = 0; k < 3; k++)
            path('', ink, 2.7, side * 5, 0, [side * (12 + k * 3), k * 3 - 2], [side * (10 + k * 4), 11]);
          path('', ink, 2.4, side * 5, -2, [side * 7, -14]);
          oval(side * 7, -14, 4, 4, bg, ink);
          oval(side * 7 + 1, -14, 2, 2, ink);
        }
        oval(0, 0, 12, 8, deck, ink);
        for (const side of action === 0 ? [1] : action === 1 ? [-1] : [-1, 1]) {
          ctx.save();
          ctx.scale(side, 1);
          const raised = action === 1;
          path('', ink, 3, 9, -1, [17, -7], [16, raised ? -27 : -14]);
          ctx.translate(16, raised ? -26 : -12);
          ctx.rotate(raised ? 0.33 : action === 2 ? 0 : 0.6);
          path(deck, ink, 1.7, 0, 0, [-10, -5, -6, -14, -3, -15], [0, -7], [5, -14], [10, -5, 0, 0]);
          ctx.restore();
        }
        path('', bg, 1.5, -4, 1, [0, 4, 4, 1]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
