import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, pictureTest, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slitLength', label: 'Slit Length', min: 0.6, max: 0.92, step: 0.01, defaultValue: 0.8 },
  { type: 'slider', key: 'stretch', label: 'Stretch', min: 0.45, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'shadow', label: 'Shadow Depth', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** Distance between slits in a row, and between rows, as shares of the short side. */
const SLIT_PITCH = 0.36;
const ROW_PITCH = 0.115;
const STEPS = 14;
/** How strongly a strap is lit along its length: [position, share]. Flat at both ends. */
const STRAP_TONES = [
  [0, 0],
  [0.16, 0.45],
  [0.36, 1],
  [0.64, 1],
  [0.84, 0.45],
  [1, 0],
] as const;

// scheme-mode: semantic — bg or colour fields behind, one sheet of paper in a foreground colour
export const kirigamiSlitLattice: PatternGenerator = {
  name: 'kirigami-slit-lattice',
  displayName: 'Kirigami Slit Lattice',
  description:
    'One sheet of paper cut with staggered slits and pulled open into a lattice of raised, twisted straps, from nearly closed to wide open, in light and shade. Kirigami paper relief.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slitLength = getParam(options, paramDefs, 'slitLength');
    const stretch = getParam(options, paramDefs, 'stretch');
    const shadow = getParam(options, paramDefs, 'shadow');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const unit = Math.min(width, height) / granularity;
    const turn = (setting() - 0.5) * 0.9 + (setting() < 0.4 ? Math.PI / 2 : 0);
    const phases = Array.from({ length: 8 }, () => setting() * TAU);
    const lightSide = setting() < 0.5 ? -1 : 1;

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : [fgColors[0]];
    const sheet = pool[Math.floor(setting() * pool.length)];
    const fields = withoutColor(pool, sheet).filter((color) => contrastRatio(color, sheet) >= 1.3);

    /** How far the sheet is pulled open here, from 0 to 1, in slow swells. */
    const openAt = (x: number, y: number) => {
      const swell =
        Math.sin(x * 2.6 + y * 1.1 + phases[0]) * 0.55 +
        Math.sin(y * 3.1 - x * 1.4 + phases[1]) * 0.45 +
        Math.sin((x + y) * 4.7 + phases[2]) * 0.18;
      const t = Math.max(0, Math.min(1, 0.5 + swell * 0.62));
      return (0.16 + 0.84 * t * t * (3 - 2 * t)) * stretch;
    };
    /** The pulled sheet does not stay square. */
    const bend = (x: number, y: number): Point => ({
      x: x + 0.045 * Math.sin(y * 3.3 + phases[3]) + 0.02 * Math.sin(x * 4.1 + phases[4]),
      y: y + 0.05 * Math.sin(x * 2.7 + phases[5]) + 0.018 * Math.sin(y * 5.3 + phases[6]),
    });

    const half = (SLIT_PITCH * slitLength) / 2;
    /** Half height of the slit in `row` with its centre at `cx`, at a distance `d` from that centre. */
    const gape = (cx: number, row: number, d: number) => {
      const u = Math.abs(d) / half;
      if (u >= 1) return 0;
      return openAt(cx, row * ROW_PITCH) * ROW_PITCH * 0.9 * Math.cos((u * Math.PI) / 2) ** 1.35;
    };
    const reach = Math.hypot(width, height) / 2 / unit + 0.12;
    const rows = Math.ceil(reach / ROW_PITCH) + 1;
    const cols = Math.ceil(reach / SLIT_PITCH) + 1;
    const centre = (row: number, col: number) => (col + (row % 2 === 0 ? 0 : 0.5)) * SLIT_PITCH;
    const shows = pictureTest({ width, height }, { unit, angle: turn });
    const trace = (points: readonly Point[]) => {
      ctx.beginPath();
      points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(turn);
    ctx.scale(unit, unit);

    // Light comes from the upper left or upper right of the picture.
    const lamp = -Math.PI / 2 + lightSide * 0.75 - turn;
    const [lx, ly] = [Math.cos(lamp), Math.sin(lamp)];
    const dark = contrastRatio(sheet, '#000000') < 2.4;
    const lit = (k: number) => lighten(sheet, k * (dark ? 0.34 : 0.42));
    const dim = (k: number) => darken(sheet, 1 - k * 0.5 * (0.45 + 0.55 * shadow));
    const tone = (k: number) => (k >= 0 ? lit(k) : dim(-k));

    ctx.fillStyle = sheet;
    ctx.fillRect(-reach * 1.2, -reach * 1.2, reach * 2.4, reach * 2.4);

    // Straps. Each runs from the middle of one slit to the middle of the next row's slit.
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const cx = centre(row, col);
        if (!shows(cx, row * ROW_PITCH, SLIT_PITCH + ROW_PITCH + 0.1)) continue;
        for (const side of [-1, 1] as const) {
          const nx = cx + (side * SLIT_PITCH) / 2;
          const upper: Point[] = [];
          const lower: Point[] = [];
          for (let i = 0; i <= STEPS; i++) {
            const x = cx + (side * i * SLIT_PITCH) / 2 / STEPS;
            const y0 = row * ROW_PITCH + gape(cx, row, x - cx);
            const y1 = (row + 1) * ROW_PITCH - gape(nx, row + 1, x - nx);
            upper.push(bend(x, y0));
            lower.push(bend(x, y1));
          }
          const [a, b, c, d] = [upper[0], upper[STEPS], lower[0], lower[STEPS]];
          const from = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
          const to = { x: (b.x + d.x) / 2, y: (b.y + d.y) / 2 };
          const open = (openAt(cx, row * ROW_PITCH) + openAt(nx, (row + 1) * ROW_PITCH)) / 2;
          // A strap leans further towards or away from the light the wider it is pulled.
          const lean = side * lightSide * Math.min(1, open * 1.25) * (0.55 + 0.45 * shadow);
          const paint = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
          for (const [at, share] of STRAP_TONES) paint.addColorStop(at, tone(lean * share));
          trace([...upper, ...lower.reverse()]);
          ctx.closePath();
          ctx.fillStyle = paint;
          ctx.fill();
          ctx.strokeStyle = paint;
          ctx.lineWidth = 0.8 / unit;
          ctx.stroke();
        }
      }
    }

    // Openings: the layer behind, with the shadow of the raised edge falling on it.
    const fieldTurn = phases[7];
    const behind = (x: number, y: number) => {
      if (fields.length === 0) return bg;
      const along = x * Math.cos(fieldTurn) + y * Math.sin(fieldTurn);
      const across = y * Math.cos(fieldTurn) - x * Math.sin(fieldTurn);
      const place = along * 1.25 + 0.35 * Math.sin(across * 2.2);
      const i = Math.floor(place + 0.5);
      const slot = ((i % (fields.length + 1)) + fields.length + 1) % (fields.length + 1);
      return slot === 0 ? bg : fields[slot - 1];
    };
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const cx = centre(row, col);
        const cy = row * ROW_PITCH;
        if (!shows(cx, cy, half + ROW_PITCH + 0.1)) continue;
        const open = openAt(cx, cy);
        const top: Point[] = [];
        const bottom: Point[] = [];
        const steps = STEPS * 2;
        for (let i = 0; i <= steps; i++) {
          const d = (i / steps) * 2 * half - half;
          const h = gape(cx, row, d) + 0.0012 * Math.sin((i / steps) * Math.PI);
          top.push(bend(cx + d, cy - h));
          bottom.push(bend(cx + d, cy + h));
        }
        const back = behind(cx, cy);
        const lens = () => trace([...top, ...[...bottom].reverse()]);
        lens();
        ctx.closePath();
        ctx.fillStyle = lerpColor(darken(back, 0.42), darken(sheet, 0.3), 0.35);
        ctx.fill();
        ctx.save();
        ctx.clip();
        const fall = 0.004 + 0.03 * shadow * open;
        ctx.translate(-lx * fall, -ly * fall);
        lens();
        ctx.closePath();
        ctx.fillStyle = back;
        ctx.fill();
        ctx.restore();

        // Cut edges: the paper's thickness catches the light on one side of the slit.
        const [near, far] = ly < 0 ? [bottom, top] : [top, bottom];
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        trace(near);
        ctx.strokeStyle = lit(1.35);
        ctx.lineWidth = 0.0022 + 0.0022 * open;
        ctx.stroke();
        trace(far);
        ctx.strokeStyle = dim(1);
        ctx.lineWidth = 0.0016 + 0.0014 * open;
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
