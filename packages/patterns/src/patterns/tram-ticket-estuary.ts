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
import { contrastingColor, forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'punchRadius', label: 'Punch Radius', min: 4, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'forkCount', label: 'Fork Count', min: 2, max: 5, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const tramTicketEstuary: PatternGenerator = {
  name: 'tram-ticket-estuary',
  displayName: 'Tram Ticket Estuary',
  description:
    'Tram tracks fan into tidal channels at round punches cut through the borders of perforated tickets. Little streetcars follow the double rails past islands and station rings.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const punchRadius = getParam(options, paramDefs, 'punchRadius');
    const forkCount = getParam(options, paramDefs, 'forkCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand),
      at = forkPlaces(rand);
    const strongest = contrastingColor(bg, fgColors, 22);
    const ink = contrastRatio(bg, strongest) > 2.5 ? strongest : contrastingColor(bg, ['#111111', '#ffffff'], 4.5);
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 1.35);
    const pick = (i: number) => colors[wrapIndex(i, colors.length)] ?? ink;
    const faint = lerpColor(bg, ink, 0.18),
      mid = lerpColor(bg, ink, 0.48);
    // One hundred drawing units span a motif. Keep its silhouette on tiny canvases.
    const scale = Math.max(
      0.57,
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.49) / 100) / granularity,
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
    const poly = (c: string, ...p: number[]) => {
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      ctx.closePath();
      fill(c);
    };

    // Each line enters on the stub side and spreads into a delta beyond the punch.
    const pitch = 64,
      slant = (plan() - 0.5) * 0.46;
    ctx.rotate(slant);
    const cos = Math.cos(slant), sin = Math.sin(slant);
    // The furthest punch is at (47, ±18), radius 10 plus a 1.3 rim.
    const radius = Math.hypot(47, 18) + 10 + 1.3 + 1;
    const visible = pictureTest(options, { unit: scale, angle: slant });
    const reach = X + Math.abs(slant) * Y,
      high = Y + Math.abs(slant) * X;
    for (let j = Math.ceil((-high - 32) / pitch); j * pitch < high + 32; j++) {
      const phase = (at(j)() - 0.5) * 99;
      const rowY = j * pitch;
      // Intersect the original row with both screen slabs in ticket coordinates.
      // cos stays positive. Horizontal rows need no second division.
      let left = Math.max(-reach - 51, (rowY * sin - X - radius) / cos);
      let right = Math.min(reach + 51, (rowY * sin + X + radius) / cos);
      if (sin !== 0) {
        const center = -rowY * cos / sin;
        const span = (Y + radius) / Math.abs(sin);
        left = Math.max(left, center - span);
        right = Math.min(right, center + span);
      }
      for (let i = Math.ceil((left - phase) / 102); i * 102 + phase < right; i++) {
        const columnX = i * 102 + phase;
        if (!visible(columnX, rowY, radius)) continue;
        const r = at(i, j),
          flip = r() < 0.5 ? -1 : 1;
        const accent = pick(i + j),
          water = pick(i - j + 2);
        const hub = 3 + r() * 10,
          tide = 12 * r() - 6;
        ctx.save();
        ctx.translate(columnX, rowY);
        ctx.scale(flip, 1);
        rect(-47, -27, 94, 54, ink, 4);
        rect(-44, -24, 88, 48, lerpColor(bg, accent, 0.13), 2);
        rect(-44, -24, 19, 48, accent);
        for (let k = -2; k <= 2; k++) dot(-25, k * 10, 1.65, ink);
        // A tiny tram with a roof collector, a row of windows and two bogies.
        line(bg, 1.6, -39, -10, -34, -16, -30, -10, -34, -6, -39, -10);
        rect(-42, -7, 15, 19, bg, 3);
        rect(-40, -4, 11, 8, ink, 1);
        line(bg, 1.4, -34.5, -4, -34.5, 4);
        for (const x of [-39, -30]) {
          dot(x, 8, 1.6, ink);
          rect(x - 1.4, 11, 2.8, 4, bg);
        }
        // The water widens between the rail beds.
        ctx.beginPath();
        ctx.moveTo(-23, tide);
        ctx.bezierCurveTo(10, tide, 18, -21, 44, -22);
        ctx.lineTo(44, 22);
        ctx.bezierCurveTo(18, 21, 10, tide, -23, tide);
        fill(lerpColor(bg, water, 0.32));
        const bend = 4 + r() * 9;
        for (const k of [-1, 1]) {
          const y = tide + k * 10;
          ctx.beginPath();
          ctx.moveTo(-19, y);
          ctx.quadraticCurveTo(-8, y - k * 5, hub - 1, y + k * 2);
          stroke(water, 1.6);
        }
        if (r() < 0.55) {
          poly(ink, -13, -15, -9, -15, -9, -21);
          poly(accent, -16, -14, -5, -14, -8, -11, -13, -11);
        }
        for (let n = 0; n < forkCount; n++) {
          const y = 36 * (n / (forkCount - 1) - 0.5);
          ctx.beginPath();
          ctx.moveTo(-24, tide);
          ctx.lineTo(hub, tide);
          ctx.bezierCurveTo(hub + bend, tide, 25, y, 49, y);
          stroke(ink, 4.8);
          stroke(bg, 1.5);
          dot(34, y, 3.4, ink);
          dot(34, y, 1.75, bg);
        }
        if (fine) for (let k = 0; k < 4; k++) line(accent, 1.2, -20 + k * 4, 16, -20 + k * 4, 21);
        // Punches remove the ends of the tracks as well as the paper rim.
        for (const [x, y, rad] of [
          [hub, tide, punchRadius],
          [-25, -27, punchRadius * 0.72],
          [-25, 27, punchRadius * 0.72],
          [47, 18, punchRadius],
          [47, -18, punchRadius],
        ]) {
          dot(x, y, rad + 1.3, ink);
          dot(x, y, rad, bg);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
