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
  { type: 'slider', key: 'mouthFlare', label: 'Mouth Flare', min: 8, max: 24, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'ribCount', label: 'Rib Count', min: 2, max: 8, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const barnacleBellows: PatternGenerator = {
  name: 'barnacle-bellows',
  displayName: 'Barnacle Bellows',
  description:
    'Colonies of jointed barnacle vents pump little jets of spray from fluted polygon mouths along scalloped rock ledges.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mouthFlare = getParam(options, paramDefs, 'mouthFlare');
    const ribCount = getParam(options, paramDefs, 'ribCount');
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

    function vent(x: number, y: number, size: number, lean: number, paint: string, open: boolean) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean);
      ctx.scale(size, size);
      // Each fold has a lit face and a recessed lip. The crest flares independently.
      const radius = (t: number) => 27 * (1 - t) + mouthFlare * t - 5 * Math.sin(Math.PI * t);
      for (let i = 0; i < ribCount; i++) {
        const t = i / ribCount,
          u = (i + 1) / ribCount,
          a = radius(t),
          b = radius(u),
          lo = -44 * t,
          hi = -44 * u;
        path(paint, ink, 1.6, -a, lo, [0, lo + 7], [a, lo], [b - 3, hi], [0, hi + 4], [3 - b, hi]);
        path(ink, '', 0, 0, lo + 7, [a, lo], [b - 3, hi], [0, hi + 4]);
        path('', bg, 1.3, -a + 3, lo, [0, lo + 6]);
      }
      const m = mouthFlare;
      path(bg, ink, 2, -m, -43, [-0.45 * m, -52], [0.62 * m, -51], [m, -43], [0, -35]);
      path(ink, '', 0, 3 - m, -43, [-0.32 * m, -48], [m - 4, -44], [1, -38]);
      if (open) {
        for (const side of [-1, 1]) path('', paint, 2.5, side * 3, -45, [side * 6, -62, side * 15, -63]);
        oval(0, -64, 2.6, 5, ink);
      } else path('', bg, 2, -2, -50, [1, -37]);
      ctx.restore();
    }
    for (let j = Math.floor(-h / 92) - 1; j <= Math.ceil(h / 92) + 1; j++) {
      const drift = place(j)() * 110;
      for (let i = Math.floor((-w - drift) / 110); i <= Math.ceil((w - drift) / 110); i++) {
        const r = place(i, j),
          rock = color(i + j),
          tint = color(Math.floor(r() * 9));
        ctx.save();
        ctx.translate(i * 110 + drift, j * 92 + 19);
        path(wash, ink, 2, -55, 1, [-17, -37, 14, 25, 55, 1], [55, 19], [18, 42, -32, -6, -55, 19]);
        path('', rock, 3, -55, 24, [-30, 8, 20, 48, 55, 24]);
        const side = r() < 0.5 ? -1 : 1;
        vent(-side * 32, 1, 0.46 + r() * 0.21, -side * 0.35, rock, r() < 0.5);
        vent(side * 8, 5, 0.82 + r() * 0.25, side * (r() - 0.5) * 0.65, tint, true);
        vent(side * 37, 10, 0.42, side * 0.4, rock, false);
        for (let k = 0; k < 5; k++) oval(r() * 90 - 45, 12 + r() * 10, 1 + r() * 3, 1.5, ink);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
