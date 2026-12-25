import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patina', label: 'Patina (new to old)', min: 0.05, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'gargoyles', label: 'Gargoyles', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws shapes in local units and knows how large a pixel is there, so no line gets thinner than that. */
class Pen {
  readonly ctx: Ctx;
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.7);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  tube(points: readonly Pt[], color: string, wide: number, edge = this.edge) {
    this.line(points, edge, wide + this.rim * 2);
    this.line(points, color, wide);
  }
  oval(x: number, y: number, rx: number, ry: number, turn: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(rx, this.fine * 0.5), Math.max(ry, this.fine * 0.5), turn, 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.oval(x, y, r, r, 0, color, edge);
  }
  ring(x: number, y: number, r: number, color: string, wide: number, from = 0, to = TAU) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

interface Tones {
  night: boolean;
  pale: string;
  ink: string;
  /** Colours with a hue of their own, or tints when the palette has a single one. */
  strong: string[];
  /** The palette colour nearest to a hue. `tint` is used instead when there is only one colour. */
  hue: (degrees: number, tint: number, without?: readonly string[]) => string;
}

function readTones(bg: string, fgColors: readonly string[]): Tones {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
  let [pale, ink] = [tones[0], tones[tones.length - 1]];
  if (contrastRatio(pale, ink) < 4) {
    if (night) pale = lerpColor(pale, '#ffffff', 0.8);
    else ink = lerpColor(ink, '#000000', 0.8);
  }
  const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
  const single = middle.length < 2;
  const base = lerpColor(middle[0] ?? ink, ink, 0.3);
  return {
    night,
    pale,
    ink,
    strong: single ? [0, 0.42, 0.66, 0.2, 0.54].map((t) => lerpColor(base, pale, t)) : middle,
    hue: (degrees, tint, without = []) => {
      if (single) return lerpColor(base, pale, tint);
      return nearestHue(without.reduce<string[]>((list, color) => withoutColor(list, color), middle), degrees);
    },
  };
}

interface Look {
  ink: string;
  white: string;
  stone: string;
  wall: string;
  water: string;
  lamp: string;
  moss: string;
  strong: string[];
  /** How much greener the copper gets where water runs. */
  streak: number;
  skin: string;
  /** From fresh copper through brown to the palest green. */
  ramp: string[];
}
type RoofKind = 'cone' | 'bell' | 'onion' | 'dome' | 'mansard';
interface Roof {
  x: number;
  /** Height of the eaves. */
  y: number;
  half: number;
  tall: number;
  kind: RoofKind;
  /** How far the tip leans to one side. */
  bend: number;
  stage: number;
  r: readonly number[];
}

/** Half widths from the eaves to the tip, in ten equal steps. */
const PROFILES: Record<RoofKind, readonly number[]> = {
  cone: [1.08, 0.92, 0.81, 0.71, 0.61, 0.51, 0.41, 0.31, 0.2, 0.11, 0.03],
  bell: [1.12, 0.86, 0.69, 0.57, 0.48, 0.4, 0.32, 0.24, 0.16, 0.09, 0.03],
  onion: [0.84, 1.0, 1.07, 1.03, 0.9, 0.69, 0.46, 0.28, 0.16, 0.09, 0.03],
  dome: [1.04, 1.03, 1.0, 0.95, 0.88, 0.79, 0.68, 0.54, 0.39, 0.22, 0.07],
  mansard: [1.06, 0.97, 0.915, 0.875, 0.845, 0.825, 0.81, 0.8, 0.795, 0.79, 0.79],
};
const widthAt = (kind: RoofKind, t: number) => {
  const at = clamp(t) * 10;
  const i = Math.min(9, Math.floor(at));
  return mix(PROFILES[kind][i], PROFILES[kind][i + 1], at - i);
};
/** A spot on the roof: u runs around the front from -1 to 1, t from the eaves to the tip. */
function onRoof(roof: Roof, u: number, t: number): [number, number] {
  const wide = roof.half * widthAt(roof.kind, t);
  const lean = roof.bend * roof.half * clamp(t) ** 2.4;
  if (roof.kind === 'mansard') return [roof.x + wide * u, roof.y - roof.tall * t];
  const a = (clamp(u, -1, 1) * Math.PI) / 2;
  return [roof.x + lean + wide * Math.sin(a), roof.y - roof.tall * t + wide * 0.2 * Math.cos(a)];
}
function rampAt(ramp: readonly string[], t: number): string {
  const at = clamp(t) * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(at));
  return lerpColor(ramp[i], ramp[i + 1], at - i);
}

/** Water runs down from windows and joints: the copper below them is the greenest. */
function drawTiles(p: Pen, roof: Roof, size: number, look: Look) {
  const { ctx } = p;
  const { r, half, tall } = roof;
  const rows = Math.max(4, Math.round(tall / (size * 0.78)));
  const flat = roof.kind === 'mansard';
  const across = (2 * half * (flat ? 1 : 1.3)) / size;
  const dt = 1 / rows;
  const outline: Pt[] = [];
  for (let i = 0; i <= 12; i++) outline.push(onRoof(roof, -1, i / 12));
  for (let i = 12; i >= 0; i--) outline.push(onRoof(roof, 1, i / 12));
  if (!flat) for (let i = 1; i < 8; i++) outline.push(onRoof(roof, 1 - i / 4, 0));
  p.line(outline, p.edge, p.rim * 3, true);
  p.fill(outline, lerpColor(look.ramp[2], look.ink, 0.4));
  const streaks = [0, 1, 2, 3].map((i) => ({ u: r[i] * 1.8 - 0.9, from: 0.25 + 0.7 * r[i + 4], wide: 0.09 + 0.12 * r[i + 8] }));
  const repair = { u: r[12] * 1.2 - 0.6, t: 0.2 + 0.4 * r[13] };
  const shiny = size > p.fine * 13;
  for (let j = 0; j < rows; j++) {
    const t = j * dt;
    const n = Math.max(3, Math.round(across * widthAt(roof.kind, t + dt / 2) ** 0.75));
    const shift = (j & 1) * 0.5;
    const tiles: { points: Pt[]; color: string; u: number; fresh: boolean }[] = [];
    for (let i = -1; i < n; i++) {
      const [u0, u1] = [i, i + 1].map((k) => clamp(((k + shift) / n) * 2 - 1, -1, 1));
      if (u1 - u0 < 0.02) continue;
      const u = (u0 + u1) / 2;
      const roll = r[(i * 13 + j * 29 + 60) % r.length];
      let stage = roof.stage + (roll - 0.5) * 0.24 + (0.5 - t) * 0.16;
      for (const s of streaks) if (t < s.from) stage += look.streak * Math.exp(-(((u - s.u) / s.wide) ** 2));
      const mended = Math.hypot((u - repair.u) * 1.3, (t - repair.t) * 1.8) < 0.24 * r[14];
      const fresh = mended || r[(i * 31 + j * 7 + 50) % r.length] < 0.05;
      const gap = (u1 - u0) * 0.05;
      const at = (a: number, b: number, sharp?: 1): Pt => [...onRoof(roof, a, t + b * dt), sharp];
      tiles.push({
        points: [at(u0 + gap, 1.25, 1), at(u0 + gap, 0.36), at(mix(u0, u1, 0.24), -0.06), at(u, -0.2), at(mix(u0, u1, 0.76), -0.06), at(u1 - gap, 0.36), at(u1 - gap, 1.25, 1)],
        color: rampAt(look.ramp, fresh ? 0.04 + roll * 0.1 : Math.max(0.18, stage)),
        u,
        fresh,
      });
    }
    ctx.fillStyle = lerpColor(look.ramp[2], look.ink, 0.55);
    ctx.beginPath();
    for (const { points } of tiles) trace(ctx, points.map(([x, y, s]): Pt => [x, y + size * 0.075, s]));
    ctx.fill();
    for (const { points, color, fresh } of tiles) {
      p.fill(points, color);
      if (!shiny) continue;
      const lit = lerpColor(color, look.white, fresh ? 0.6 : 0.26);
      p.line([points[1], points[2], points[3]].map(([x, y]): Pt => [x + size * 0.07, y - size * 0.06]), lit, size * 0.055);
    }
  }
  // Round shading over the whole roof
  p.clip(outline, () => {
    const light = ctx.createLinearGradient(roof.x - half, 0, roof.x + half, 0);
    light.addColorStop(0, withAlpha(look.ink, 0.22));
    light.addColorStop(0.26, withAlpha(look.white, 0.16));
    light.addColorStop(0.55, withAlpha(look.ink, 0.02));
    light.addColorStop(1, withAlpha(look.ink, flat ? 0.24 : 0.46));
    ctx.fillStyle = light;
    ctx.fillRect(roof.x - half * 1.4, roof.y - tall * 1.05, half * 2.8, tall * 1.3);
  });
}

/** A round window with a hood of its own. */
function drawDormer(p: Pen, x: number, y: number, size: number, look: Look, stage: number, lit: boolean) {
  p.in(x, y, size, size, 0, (q) => {
    const hood = rampAt(look.ramp, stage);
    q.form([[-1.1, 0.95, 1], [-1.1, -0.1], [-0.62, -0.92], [0, -1.35, 1], [0.62, -0.92], [1.1, -0.1], [1.1, 0.95, 1]], hood);
    q.line([[-0.94, 0.7], [-0.94, -0.06], [-0.5, -0.78], [0, -1.12, 1]], lerpColor(hood, look.white, 0.4), 0.1);
    q.disc(0, 0, 0.76, look.stone, q.edge);
    q.disc(0, 0, 0.56, lit ? look.lamp : lerpColor(look.ink, look.water, 0.24), q.edge);
    q.line([[-0.56, 0], [0.56, 0]], q.edge, 0.1);
    q.line([[0, -0.56], [0, 0.56]], q.edge, 0.1);
    if (lit) q.oval(-0.24, -0.24, 0.14, 0.1, -0.7, look.white);
    q.form(box(-1.2, 0.84, 1.2, 1.06), look.stone);
  });
}

function drawFinial(p: Pen, x: number, y: number, size: number, kind: number, look: Look, stage: number) {
  p.in(x, y, size, size, 0, (q) => {
    const metal = rampAt(look.ramp, stage);
    q.tube([[0, 0.2], [0, -1.6]], metal, 0.13);
    q.disc(0, -0.18, 0.3, metal, q.edge);
    q.disc(-0.1, -0.28, 0.09, lerpColor(metal, look.white, 0.6));
    if (kind === 0) {
      // A cock turns with the wind
      q.line([[-0.8, -1.06], [0.8, -1.06]], q.edge, 0.14);
      q.form([[-0.2, -1.2, 1], [-0.72, -1.78], [-0.4, -1.86], [-0.16, -1.62], [0.16, -1.66], [0.3, -2.02], [0.5, -2.04], [0.74, -1.86, 1], [0.54, -1.76], [0.4, -1.4], [0.14, -1.18]], look.ramp[1]);
      q.form([[0.28, -2.02, 1], [0.24, -2.26], [0.38, -2.16], [0.46, -2.32], [0.54, -2.04, 1]], look.strong[0]);
    } else if (kind === 1) {
      const flag = look.strong[Math.floor(stage * 97) % look.strong.length];
      q.form([[0.06, -1.62, 1], [0.6, -1.74], [1.2, -1.5, 1], [0.8, -1.3], [0.06, -1.08, 1]], flag);
      q.disc(0, -1.68, 0.12, metal, q.edge);
    } else if (kind === 2) {
      // A moon
      q.form([[0.24, -2.16, 1], [-0.24, -2.08], [-0.44, -1.76], [-0.22, -1.42], [0.26, -1.38, 1], [-0.02, -1.6], [-0.02, -1.94]], look.ramp[0]);
    } else {
      q.disc(0, -0.76, 0.18, metal, q.edge);
      q.form([[-0.1, -1.3, 1], [0, -2.1, 1], [0.1, -1.3, 1]], metal);
    }
  });
}

/** Stone below the eaves: joints, a cornice and a lit window or two. */
function drawWall(p: Pen, roof: Roof, look: Look) {
  const { ctx } = p;
  const { x, y, r } = roof;
  const half = roof.half * (roof.kind === 'mansard' ? 0.96 : 0.84);
  const deep = 0.62;
  const flat = roof.kind === 'mansard';
  const dip = flat ? 0 : half * 0.2;
  const wall: Pt[] = [[x - half, y - 0.02, 1], [x - half, y + deep, 1], [x + half, y + deep, 1], [x + half, y - 0.02, 1]];
  p.line(wall, p.edge, p.rim * 2);
  p.fill(wall, look.wall);
  p.clip(wall, () => {
    const line = lerpColor(look.wall, look.ink, 0.26);
    if (p.fine < 0.006) for (let j = 0; j < 9; j++) {
      const at = y + 0.05 + j * 0.055;
      p.line([[x - half, at], [x, at + dip], [x + half, at]], line, 0.0022);
      for (let i = 0; i < 6; i++) {
        const u = -0.9 + i * 0.36 + (j & 1) * 0.18;
        p.line([[x + half * u, at + dip * (1 - u * u)], [x + half * u, at + 0.055 + dip * (1 - u * u)]], line, 0.0022);
      }
    }
    for (const u of flat ? [-0.62, 0, 0.62] : [-0.42, 0.42]) {
      const lit = r[Math.floor((u + 1) * 9) + 20] < 0.62;
      const [wx, wy] = [x + half * u, y + 0.13 + dip * 0.7];
      const arch: Pt[] = [[wx - 0.024, wy + 0.07, 1], [wx - 0.024, wy], [wx, wy - 0.034], [wx + 0.024, wy], [wx + 0.024, wy + 0.07, 1]];
      p.line(arch, look.stone, 0.022);
      p.form(arch, lit ? look.lamp : lerpColor(look.ink, look.water, 0.2));
      p.line([[wx, wy - 0.03], [wx, wy + 0.07]], p.edge, 0.004);
      p.line([[wx - 0.022, wy + 0.022], [wx + 0.022, wy + 0.022]], p.edge, 0.004);
      p.line([[wx - 0.034, wy + 0.077], [wx + 0.034, wy + 0.077]], look.stone, 0.011);
    }
    const shade = ctx.createLinearGradient(x - half, 0, x + half, 0);
    shade.addColorStop(0, withAlpha(look.white, 0.1));
    shade.addColorStop(1, withAlpha(look.ink, flat ? 0.12 : 0.38));
    ctx.fillStyle = shade;
    ctx.fillRect(x - half, y - 0.05, half * 2, deep + 0.1);
    p.line([[x - half * 1.1, y + 0.012], [x, y + 0.012 + dip * 1.2], [x + half * 1.1, y + 0.012]], withAlpha(look.ink, 0.42), 0.05);
  });
}

// ── Gargoyles ──

type Mood = 'open' | 'bored' | 'asleep' | 'happy' | 'cross' | 'sly' | 'shocked' | 'sad';
function drawEyes(p: Pen, dx: number, y: number, s: number, mood: Mood, look: Look, skin: string) {
  const cut = lerpColor(skin, look.ink, 0.8);
  for (const k of [-1, 1]) {
    const x = k * dx;
    if (mood === 'asleep') p.line([[x - s, y], [x, y + s * 0.6], [x + s, y]], cut, 0.1);
    else if (mood === 'happy') p.line([[x - s, y + s * 0.4], [x, y - s * 0.5], [x + s, y + s * 0.4]], cut, 0.11);
    else {
      p.disc(x, y, s, look.white, p.edge);
      const [px, py] = mood === 'sly' ? [s * 0.46, 0] : mood === 'sad' ? [0, s * 0.3] : mood === 'bored' ? [0, s * 0.24] : [-k * s * 0.1, 0];
      p.disc(x + px, y + py, s * (mood === 'shocked' ? 0.3 : 0.5), look.ink);
      if (mood === 'bored' || mood === 'sly') p.fill([[x - s * 1.1, y - s * 1.1, 1], [x + s * 1.1, y - s * 1.1, 1], [x + s * 1.1, y - s * 0.02, 1], [x - s * 1.1, y - s * 0.02, 1]], skin);
      if (mood === 'bored' || mood === 'sly') p.line([[x - s * 1.05, y], [x + s * 1.05, y]], cut, 0.09);
      const brow: Pt[] = mood === 'cross' ? [[x - k * s * 1.2, y - s * 0.5], [x + k * s * 1.2, y - s * 1.6]] : mood === 'sad' ? [[x - k * s * 0.9, y - s * 1.7], [x + k * s * 1.2, y - s * 0.9]] : [[x - s, y - s * 1.6], [x, y - s * 1.9], [x + s, y - s * 1.6]];
      p.line(brow, cut, 0.14);
    }
  }
}

type Head = (p: Pen, c: { skin: string; dark: string; light: string }, look: Look) => void;
const mouth = (p: Pen, y: number, rx: number, ry: number, look: Look) => p.oval(0, y, rx, ry, 0, look.ink, p.edge);
const pair = (p: Pen, points: readonly Pt[], color: string) => [-1, 1].forEach((k) => p.form(points.map(([x, y, s]): Pt => [x * k, y, s]), color));
const HEADS: { draw: Head; mood: Mood; spout: number }[] = [
  // Dragon, in a temper
  { mood: 'cross', spout: 0.62, draw: (p, c, l) => {
    pair(p, [[0.3, -0.7, 1], [0.62, -1.02], [1.1, -1.32, 1], [1.02, -0.86], [0.7, -0.42, 1]], c.light);
    pair(p, [[0.78, -0.16, 1], [1.34, -0.34, 1], [1.12, 0.02], [1.2, 0.3, 1], [0.76, 0.3, 1]], c.dark);
    p.form([[-0.72, -0.6], [0, -0.86], [0.72, -0.6], [0.86, 0], [0.62, 0.66], [0, 0.92], [-0.62, 0.66], [-0.86, 0]], c.skin);
    p.form([[-0.5, 0.12], [0, -0.04], [0.5, 0.12], [0.62, 0.5], [0, 0.72], [-0.62, 0.5]], c.light);
    for (const k of [-1, 1]) p.oval(k * 0.2, 0.18, 0.08, 0.05, k * 0.5, l.ink);
    mouth(p, 0.62, 0.4, 0.24, l);
    pair(p, [[0.22, 0.46, 1], [0.34, 0.74, 1], [0.42, 0.46, 1]], l.white);
  } },
  // Cat, bored by the weather
  { mood: 'bored', spout: 0.5, draw: (p, c, l) => {
    pair(p, [[0.2, -0.7, 1], [0.76, -1.28, 1], [0.86, -0.4, 1]], c.skin);
    pair(p, [[0.42, -0.72, 1], [0.7, -1.04, 1], [0.74, -0.56, 1]], c.dark);
    p.form([[-0.8, -0.5], [0, -0.74], [0.8, -0.5], [0.94, 0.1], [0.56, 0.7], [0, 0.82], [-0.56, 0.7], [-0.94, 0.1]], c.skin);
    pair(p, [[0.02, 0.24], [0.34, 0.16], [0.44, 0.42], [0.2, 0.52]], c.light);
    p.fill([[-0.13, 0.08, 1], [0.13, 0.08, 1], [0, 0.24, 1]], l.ink);
    mouth(p, 0.52, 0.2, 0.17, l);
    for (const k of [-1, 1]) for (const y of [0.22, 0.38]) p.line([[k * 0.5, y], [k * 1.16, y - 0.1 + (y - 0.22)]], c.dark, 0.05);
  } },
  // Frog, who loves rain
  { mood: 'happy', spout: 0.44, draw: (p, c, l) => {
    pair(p, [[0.24, -0.5], [0.32, -1.0], [0.68, -1.06], [0.86, -0.7], [0.8, -0.36]], c.skin);
    p.form([[-0.9, -0.34], [0, -0.62], [0.9, -0.34], [1.16, 0.14], [0.8, 0.62], [0, 0.78], [-0.8, 0.62], [-1.16, 0.14]], c.skin);
    p.line([[-0.98, 0.1], [-0.6, 0.38], [0, 0.46], [0.6, 0.38], [0.98, 0.1]], l.ink, 0.1);
    mouth(p, 0.46, 0.36, 0.2, l);
    for (const [x, y] of [[-0.7, -0.14], [0.76, -0.1], [-0.36, -0.36], [0.3, -0.34]]) p.disc(x, y, 0.08, c.dark);
  } },
  // Owl, shocked
  { mood: 'shocked', spout: 0.42, draw: (p, c, l) => {
    p.form([[-0.92, -1.12, 1], [-0.4, -0.76], [0, -0.7], [0.4, -0.76], [0.92, -1.12, 1], [0.94, 0.1], [0.56, 0.72], [0, 0.88], [-0.56, 0.72], [-0.94, 0.1]], c.skin);
    for (const k of [-1, 1]) p.disc(k * 0.42, -0.18, 0.42, c.light, p.edge);
    for (const [x, y] of [[-0.3, 0.62], [0.3, 0.62], [0, 0.74]]) p.line([[x - 0.12, y - 0.08], [x, y + 0.04], [x + 0.12, y - 0.08]], c.dark, 0.06);
    mouth(p, 0.36, 0.19, 0.24, l);
    p.form([[-0.22, 0.14, 1], [0, -0.02], [0.22, 0.14, 1], [0, 0.34, 1]], l.ramp[1]);
  } },
  // Bulldog, sad to the bone
  { mood: 'sad', spout: 0.44, draw: (p, c, l) => {
    pair(p, [[0.56, -0.72], [1.02, -0.62], [1.16, -0.02], [0.92, 0.2], [0.74, -0.2]], c.dark);
    p.form([[-0.74, -0.62], [0, -0.78], [0.74, -0.62], [0.88, 0.1], [0.7, 0.72], [0, 0.86], [-0.7, 0.72], [-0.88, 0.1]], c.skin);
    mouth(p, 0.5, 0.42, 0.24, l);
    pair(p, [[0.0, 0.12], [0.4, 0.04], [0.76, 0.34], [0.7, 0.7], [0.42, 0.66], [0.2, 0.42]], c.light);
    p.oval(0, 0.1, 0.2, 0.13, 0, l.ink);
    pair(p, [[0.16, 0.72, 1], [0.22, 0.48, 1], [0.32, 0.72, 1]], l.white);
    for (const y of [-0.5, -0.62]) p.line([[-0.26, y], [0, y + 0.07], [0.26, y]], c.dark, 0.06);
  } },
  // Goat with a plan
  { mood: 'sly', spout: 0.62, draw: (p, c, l) => {
    for (const k of [-1, 1]) p.tube([[k * 0.3, -0.6], [k * 0.76, -1.06], [k * 1.24, -0.72], [k * 1.16, -0.2], [k * 0.86, -0.3]], c.light, 0.24);
    pair(p, [[0.62, -0.3, 1], [1.0, 0.0], [1.04, 0.24, 1], [0.62, 0.02, 1]], c.dark);
    p.form([[-0.14, 0.78, 1], [0.14, 0.78, 1], [0.1, 1.1], [0, 1.4, 1], [-0.1, 1.1]], c.light);
    p.form([[-0.6, -0.62], [0, -0.78], [0.6, -0.62], [0.68, -0.1], [0.42, 0.6], [0, 0.92], [-0.42, 0.6], [-0.68, -0.1]], c.skin);
    p.oval(0, 0.36, 0.34, 0.24, 0, c.light, p.edge);
    for (const k of [-1, 1]) p.oval(k * 0.13, 0.28, 0.055, 0.08, k * 0.3, l.ink);
    mouth(p, 0.64, 0.24, 0.14, l);
  } },
  // Fish out of water, in the rain
  { mood: 'open', spout: 0.4, draw: (p, c, l) => {
    p.form([[-0.4, -0.6, 1], [-0.34, -1.16, 1], [-0.12, -0.92], [0, -1.32, 1], [0.12, -0.92], [0.34, -1.16, 1], [0.4, -0.6, 1]], c.dark);
    pair(p, [[0.7, -0.2, 1], [1.3, -0.52, 1], [1.12, -0.12], [1.36, 0.14, 1], [1.08, 0.2], [1.14, 0.54, 1], [0.66, 0.34, 1]], c.dark);
    p.form([[-0.72, -0.52], [0, -0.74], [0.72, -0.52], [0.86, 0.1], [0.54, 0.7], [0, 0.86], [-0.54, 0.7], [-0.86, 0.1]], c.skin);
    p.oval(0, 0.38, 0.42, 0.36, 0, c.light, p.edge);
    mouth(p, 0.38, 0.26, 0.22, l);
    for (const k of [-1, 1]) p.line([[k * 0.62, 0.02], [k * 0.52, 0.3], [k * 0.6, 0.52]], c.dark, 0.06);
  } },
  // Imp, very pleased with itself
  { mood: 'cross', spout: 0.44, draw: (p, c, l) => {
    pair(p, [[0.6, -0.42, 1], [1.24, -0.72], [1.66, -0.86, 1], [1.4, -0.3], [0.74, 0.16, 1]], c.skin);
    pair(p, [[0.2, -0.68, 1], [0.34, -1.12, 1], [0.52, -0.6, 1]], c.light);
    p.form([[-0.68, -0.6], [0, -0.78], [0.68, -0.6], [0.84, -0.04], [0.5, 0.6], [0, 1.0, 1], [-0.5, 0.6], [-0.84, -0.04]], c.skin);
    p.form([[-0.62, 0.14, 1], [0, 0.34], [0.62, 0.14, 1], [0.4, 0.6], [0, 0.72], [-0.4, 0.6]], l.ink);
    for (const x of [-0.4, -0.2, 0.2, 0.4]) p.fill([[x - 0.09, 0.22 + Math.abs(x) * -0.05, 1], [x + 0.09, 0.22 + Math.abs(x) * -0.05, 1], [x, 0.42, 1]], l.white);
    p.form([[-0.1, 0.02], [0, -0.24], [0.1, 0.02], [0, 0.12]], c.light);
  } },
  // Bat, asleep on duty
  { mood: 'asleep', spout: 0.48, draw: (p, c, l) => {
    pair(p, [[0.1, -0.56, 1], [0.36, -1.44], [0.86, -1.5, 1], [1.04, -0.8], [0.84, -0.24, 1]], c.skin);
    pair(p, [[0.36, -0.66, 1], [0.52, -1.16], [0.78, -1.22, 1], [0.86, -0.76], [0.74, -0.44, 1]], c.dark);
    p.form([[-0.74, -0.48], [0, -0.66], [0.74, -0.48], [0.88, 0.1], [0.5, 0.68], [0, 0.8], [-0.5, 0.68], [-0.88, 0.1]], c.skin);
    p.form([[-0.2, 0.22], [-0.12, 0.0], [0, 0.06], [0.12, 0.0], [0.2, 0.22], [0, 0.28]], c.light);
    mouth(p, 0.5, 0.24, 0.17, l);
    pair(p, [[0.1, 0.36, 1], [0.15, 0.56, 1], [0.21, 0.36, 1]], l.white);
  } },
  // Boar, glad of the company
  { mood: 'happy', spout: 0.66, draw: (p, c, l) => {
    pair(p, [[0.3, -0.62, 1], [0.6, -1.06, 1], [1.0, -0.72], [0.82, -0.3, 1]], c.dark);
    for (const x of [-0.16, 0, 0.16]) p.line([[x, -0.7], [x * 1.6, -1.06]], c.dark, 0.1);
    p.form([[-0.78, -0.5], [0, -0.78], [0.78, -0.5], [0.94, 0.12], [0.6, 0.7], [0, 0.88], [-0.6, 0.7], [-0.94, 0.12]], c.skin);
    mouth(p, 0.62, 0.34, 0.16, l);
    p.oval(0, 0.28, 0.42, 0.29, 0, c.light, p.edge);
    for (const k of [-1, 1]) p.oval(k * 0.15, 0.28, 0.07, 0.11, 0, l.ink);
    pair(p, [[0.38, 0.6, 1], [0.52, 0.18, 1], [0.6, 0.6, 1]], l.white);
  } },
];

/** It crouches on the eaves with its head to the left of 0,0. Feathers or leather for wings. */
function drawGargoyle(p: Pen, kind: number, r: readonly number[], look: Look) {
  const skin = lerpColor(look.stone, look.moss, 0.1 + 0.2 * r[0]);
  const c = { skin, dark: lerpColor(skin, look.ink, 0.36), light: lerpColor(skin, look.white, 0.4) };
  p.tube([[0.5, -0.06], [0.8, 0.02], [0.94, -0.26], [0.78, -0.44]], c.dark, 0.09);
  p.form([[0.78, -0.34, 1], [0.56, -0.52, 1], [0.8, -0.72, 1], [0.96, -0.46, 1]], c.dark);
  const wing: Pt[] = r[1] < 0.6 ? [[0.0, -0.44, 1], [0.1, -0.98], [0.34, -1.4, 1], [0.6, -1.12], [0.98, -1.16, 1], [0.94, -0.88], [1.14, -0.68, 1], [0.8, -0.52], [0.46, -0.3, 1]] : [[0.0, -0.44, 1], [0.12, -1.0], [0.44, -1.42], [0.72, -1.28], [0.68, -1.12, 1], [0.92, -1.0], [0.82, -0.86, 1], [0.98, -0.68], [0.46, -0.3, 1]];
  p.form(wing, c.dark);
  for (const [x, y] of [[0.36, -1.24], [0.82, -1.06], [0.94, -0.72]]) p.line([[0.12, -0.5], [mix(0.12, x, 0.5) + 0.04, mix(-0.5, y, 0.5) - 0.08], [x, y]], lerpColor(c.dark, look.white, 0.26), 0.045);
  p.form([[-0.3, -0.62], [0.06, -0.78], [0.42, -0.62], [0.62, -0.24], [0.54, 0.06], [0.1, 0.08], [-0.2, -0.16]], c.skin);
  for (const t of [0, 1, 2]) p.line([[0.24 + t * 0.12, -0.62 + t * 0.12], [0.16 + t * 0.12, -0.46 + t * 0.12]], c.dark, 0.05);
  p.oval(0.36, -0.12, 0.25, 0.23, 0.2, c.light, p.edge);
  p.form([[0.02, 0.1], [0.06, -0.04], [0.42, -0.02], [0.46, 0.1]], c.skin);
  p.tube([[-0.12, -0.42], [-0.2, -0.16], [-0.12, 0.02]], c.skin, 0.2);
  for (const x of [-0.24, -0.13, -0.02]) p.form([[x - 0.05, 0, 1], [x + 0.05, 0, 1], [x + 0.03, 0.12], [x, 0.2, 1], [x - 0.04, 0.12]], c.light);
  const head = HEADS[kind];
  p.in(-0.42, -0.62, 0.4, 0.4, -0.08 + (r[2] - 0.5) * 0.3, (q) => {
    head.draw(q, c, look);
    drawEyes(q, kind === 2 ? 0.55 : kind === 3 ? 0.42 : 0.36, kind === 2 ? -0.72 : kind === 5 ? -0.24 : -0.18, kind === 3 ? 0.28 : kind === 6 ? 0.24 : 0.2, head.mood, look, skin);
  });
}

/** A stream along a path: `wide` gives its thickness at every point. */
function taper(path: readonly Pt[], wide: readonly number[]): Pt[] {
  const side = (k: number) => path.map(([x, y], i): Pt => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [x - (k * wide[i] * (b[1] - a[1])) / d / 2, y + (k * wide[i] * (b[0] - a[0])) / d / 2];
  });
  return [...side(1), ...side(-1).reverse()];
}

/** Rain that has come down a roof leaves through a mouth and falls in an arc. */
function drawSpout(p: Pen, x: number, y: number, side: number, long: number, look: Look, r: readonly number[]) {
  const at = (dx: number, dy: number): Pt => [x + side * dx, y + dy];
  const reach = mix(0.07, 0.11, r[0]);
  const path = [at(0, 0), at(reach * 0.5, 0.012), at(reach * 0.88, long * 0.3), at(reach * 1.06, long * 0.66), at(reach * 1.12, long)];
  const jet = taper(path, [0.02, 0.025, 0.023, 0.018, 0.005]);
  p.form(jet, look.water, lerpColor(look.water, look.ink, 0.5));
  p.line(path.slice(0, 4).map(([a, b]): Pt => [a - 0.003, b]), look.white, 0.0065);
  // The stream breaks up into drops
  for (let i = 0; i < 7; i++) {
    const [dx, dy] = [side * reach * 1.12 + (r[i + 1] - 0.5) * 0.045, long * (0.8 + 0.42 * r[(i * 3 + 2) % 8])];
    p.form([[x + dx, y + dy - 0.014, 1], [x + dx + 0.0055, y + dy], [x + dx, y + dy + 0.0065], [x + dx - 0.0055, y + dy]], look.water, lerpColor(look.water, look.ink, 0.5));
  }
}

function drawPigeon(p: Pen, x: number, y: number, size: number, side: number, color: string, look: Look) {
  p.in(x, y, size * side, size, 0, (q) => {
    for (const k of [0.02, 0.2]) q.line([[k, -0.2], [k, 0.02]], look.strong[0], 0.08);
    const body: Pt[] = [[-1.0, -0.36, 1], [-0.4, -0.72], [0.2, -0.88], [0.34, -1.18], [0.6, -1.3], [0.78, -1.12], [0.72, -0.8], [0.58, -0.4], [0.1, -0.14], [-0.4, -0.2]];
    q.form(body, color);
    q.fill([[0.3, -1.0], [0.66, -0.9], [0.6, -0.62], [0.28, -0.72]], lerpColor(look.ramp[4], color, 0.2));
    q.form([[-0.86, -0.4, 1], [-0.3, -0.66], [0.2, -0.66], [0.14, -0.34], [-0.3, -0.26]], lerpColor(color, look.white, 0.34));
    for (const k of [-0.36, -0.12]) q.line([[k, -0.6], [k - 0.16, -0.28]], lerpColor(color, look.ink, 0.6), 0.09);
    q.form([[0.76, -1.16, 1], [1.02, -1.04, 1], [0.76, -1.0, 1]], look.ramp[1]);
    q.disc(0.6, -1.12, 0.07, look.ink);
  });
}

/** The roofer on the rope, with a new tile in one hand. */
function drawRoofer(p: Pen, x: number, y: number, size: number, rope: readonly [number, number], look: Look, r: readonly number[]) {
  const coat = look.strong[Math.floor(r[0] * look.strong.length)];
  const legs = look.strong.find((color) => contrastRatio(color, coat) > 1.6 && contrastRatio(color, look.skin) > 1.3) ?? look.ink;
  const cloth = contrastRatio(coat, look.skin) > 1.3 ? coat : lerpColor(coat, look.ink, 0.5);
  p.in(x, y, size, size, 0, (q) => {
    q.tube([[-0.06, -0.5], [-0.24, -0.26], [-0.16, 0.02]], legs, 0.15);
    q.tube([[0.08, -0.5], [0.28, -0.3], [0.2, -0.04]], legs, 0.15);
    q.form([[-0.24, 0.0, 1], [-0.06, -0.02], [-0.04, 0.08, 1], [-0.28, 0.08, 1]], look.ink);
    q.form([[0.12, -0.06, 1], [0.3, -0.08], [0.32, 0.02, 1], [0.08, 0.02, 1]], look.ink);
    q.form([[-0.17, -0.98], [0.15, -0.98], [0.2, -0.7], [0.15, -0.46], [-0.15, -0.46], [-0.2, -0.7]], cloth);
    q.line([[-0.18, -0.54], [0.18, -0.54]], look.lamp, 0.08);
    for (const k of [-1, 1]) q.line([[k * 0.11, -0.95], [k * 0.12, -0.56]], look.lamp, 0.05);
    // One hand holds the tile, the other swings the hammer
    q.tube([[-0.14, -0.88], [-0.4, -0.8], [-0.52, -0.98]], cloth, 0.12);
    q.disc(-0.53, -1.02, 0.065, look.skin, q.edge);
    q.form([[-0.8, -1.3, 1], [-0.42, -1.3, 1], [-0.42, -1.1], [-0.6, -0.94], [-0.8, -1.1]], look.ramp[0]);
    q.line([[0.46, -1.04], [0.58, -1.44]], lerpColor(look.lamp, look.ink, 0.5), 0.06);
    q.form(box(0.44, -1.58, 0.78, -1.42), lerpColor(look.stone, look.ink, 0.4));
    q.tube([[0.14, -0.88], [0.38, -0.84], [0.46, -1.04]], cloth, 0.12);
    q.disc(0.47, -1.08, 0.065, look.skin, q.edge);
    q.disc(0, -1.16, 0.17, look.skin, q.edge);
    q.form([[-0.2, -1.2, 1], [-0.17, -1.36], [0, -1.42], [0.17, -1.36], [0.2, -1.2, 1]], look.lamp);
    q.line([[-0.25, -1.2], [0.25, -1.2]], q.edge, 0.06);
    for (const k of [-0.07, 0.07]) q.disc(k, -1.12, 0.022, look.ink);
    q.line([[-0.06, -1.06], [0, -1.035], [0.06, -1.06]], look.ink, 0.028);
  });
  // The rope passes beside the shoulder and is hooked to the belt
  const line: Pt[] = [rope, [x + size * 0.27, y - size * 1.1], [x + size * 0.25, y - size * 0.7], [x + size * 0.12, y - size * 0.52]];
  p.line(line, p.edge, 0.0085);
  p.line(line, lerpColor(look.lamp, look.white, 0.4), 0.005);
  p.ring(x + size * 0.11, y - size * 0.52, size * 0.07, look.white, 0.004);
}

const [CELL, ROW] = [0.47, 0.54];
const KINDS: RoofKind[] = ['cone', 'mansard', 'onion', 'bell', 'cone', 'dome', 'bell', 'mansard', 'onion'];

// scheme-mode: semantic — copper from the warm colour, patina from the green one, stone from the background
export const gargoyleCopperRoofs: PatternGenerator = {
  name: 'gargoyle-copper-roofs',
  displayName: 'Gargoyle Copper Roofs',
  description:
    'Cathedral roofs of copper scale tiles in the rain, from bright new metal to deep green patina: spires, onion domes and mansards with round windows, moody gargoyles that spit water from the eaves, pigeons and a roofer on a rope. Gothic, medieval, rooftop, verdigris.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const patina = getParam(options, paramDefs, 'patina');
    const gargoyles = getParam(options, paramDefs, 'gargoyles');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftX, shiftY, kindRoll, headRoll] = rolls(place(0), 4);

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.5);
    const copper = lerpColor(hue(18, 0.42), hue(38, 0.5), 0.36);
    const green = hue(158, 0.22);
    const cool = hue(212, 0.12);
    const look: Look = {
      ink,
      white,
      stone: lerpColor(lerpColor(pale, ink, night ? 0.26 : 0.34), cool, 0.16),
      wall: night ? lerpColor(lerpColor(bg, cool, 0.2), pale, 0.1) : lerpColor(lerpColor(bg, ink, 0.07), copper, 0.17),
      water: lerpColor(cool, white, 0.6),
      lamp: lerpColor(hue(46, 0.8), white, 0.14),
      moss: green,
      streak: mix(0.16, 0.38, patina),
      strong,
      skin: hasWarmth(fgColors) ? '#e8b48c' : lerpColor(pale, ink, 0.12),
      ramp: [lerpColor(copper, white, 0.28), copper, lerpColor(copper, ink, 0.46), lerpColor(green, ink, 0.34), green, lerpColor(green, white, 0.46)],
    };

    ctx.save();
    ctx.fillStyle = lerpColor(look.wall, lerpColor(ink, cool, 0.4), night ? 0.3 : 0.5);
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, bg, night ? 0 : 0.05), 0.0014);
    // Tiles never get too small to see; far roofs simply have fewer of them
    const tile = Math.max(0.052 * tileSize, pen.fine * 7.5 * Math.sqrt(tileSize));

    const roofAt = (col: number, row: number): Roof => {
      const r = rolls(place(1, col, row), 101);
      const kind = KINDS[wrapIndex(col * 4 + row * 2 + Math.floor(kindRoll * KINDS.length), KINDS.length)];
      const flat = kind === 'mansard';
      return {
        x: (col + shiftX + (row & 1) * 0.5) * CELL + (r[90] - 0.5) * 0.06,
        y: (row + shiftY) * ROW + (r[91] - 0.5) * 0.08,
        half: flat ? 0.27 : mix(0.178, 0.212, r[92]),
        tall: flat ? mix(0.26, 0.32, r[93]) : kind === 'dome' ? mix(0.24, 0.29, r[93]) : mix(0.4, 0.54, r[93]),
        kind,
        bend: kind === 'bell' || kind === 'cone' ? (r[94] - 0.5) * 0.9 : 0,
        stage: mix(0.02, 0.88, patina) + (r[95] - 0.5) * mix(0.3, 0.6, patina),
        r,
      };
    };

    const drawRoof = (roof: Roof, col: number, row: number) => {
      const { r, half, tall, kind } = roof;
      const flat = kind === 'mansard';
      drawWall(pen, roof, look);
      drawTiles(pen, roof, tile, look);
      const old = clamp(roof.stage + 0.1);
      // Gutter
      const eaves = Array.from({ length: 9 }, (_, i): Pt => onRoof(roof, -1 + i / 4, -0.01));
      pen.line(eaves, pen.edge, 0.022 + pen.rim * 2);
      pen.line(eaves, rampAt(look.ramp, old), 0.021);
      pen.line(eaves.map(([x, y]): Pt => [x, y - 0.005]), lerpColor(rampAt(look.ramp, old), white, 0.42), 0.005);
      const tip = onRoof(roof, 0, 1);
      if (flat) {
        // Iron lace along the ridge
        const [a, b] = [onRoof(roof, -1, 1), onRoof(roof, 1, 1)];
        pen.line([a, b], pen.edge, 0.022);
        pen.line([a, b], rampAt(look.ramp, old), 0.015);
        for (let i = 0; i <= 12; i++) {
          const x = mix(a[0], b[0], i / 12);
          pen.line([[x, a[1]], [x, a[1] - (i % 3 ? 0.024 : 0.042)]], pen.edge, 0.0065);
          pen.disc(x, a[1] - (i % 3 ? 0.027 : 0.046), i % 3 ? 0.0055 : 0.0085, i % 3 ? pen.edge : look.ramp[1], pen.edge);
        }
        for (const u of [-0.52, 0.52]) drawDormer(pen, ...onRoof(roof, u, 0.4), 0.052, look, old, r[Math.floor(u * 9) + 30] < 0.7);
      } else {
        drawFinial(pen, tip[0], tip[1] + 0.012, kind === 'dome' ? 0.056 : 0.048, Math.floor(r[96] * 4), look, old);
        if (kind !== 'bell') drawDormer(pen, ...onRoof(roof, (r[97] - 0.5) * 0.5, kind === 'onion' ? 0.3 : 0.24), 0.04, look, old, r[98] < 0.7);
      }
      const seats = rolls(place(2, col, row), 12);
      if (!flat && kind !== 'onion' && seats[0] < 0.15) {
        const y = onRoof(roof, 0, kind === 'dome' ? 0.62 : 0.46)[1];
        drawRoofer(pen, tip[0] - 0.034, y + 0.03, 0.125, [tip[0], tip[1] - 0.02], look, seats.slice(1));
      }
      for (let i = 0; i < 3; i++) {
        if (seats[4 + i] > 0.5) continue;
        const [x, y] = flat && i === 1 ? onRoof(roof, seats[7 + i] - 0.5, 1.14) : onRoof(roof, (seats[7 + i] - 0.5) * 1.3, -0.03);
        drawPigeon(pen, x, y, 0.032, seats[7 + i] < 0.5 ? 1 : -1, lerpColor(lerpColor(pale, ink, 0.42), cool, 0.3), look);
      }
    };
    /** One gargoyle for each gap between two roofs. It sits on either side and leans out over the roofs in front. */
    const drawGuard = (col: number, row: number) => {
      const r = rolls(place(3, col, row), 14);
      if (r[0] > gargoyles && wrapIndex(col + row, 2) > 0) return;
      const side = r[12] < 0.5 ? 1 : -1;
      const roof = roofAt(side > 0 ? col : col + 1, row);
      const size = mix(0.145, 0.172, r[1]);
      const kind = wrapIndex(col * 3 + row * 4 + Math.floor(headRoll * HEADS.length), HEADS.length);
      const [x, y] = onRoof(roof, side * 0.8, 0.02);
      if (r[2] < 0.85) drawSpout(pen, x + side * size * 0.42, y - size * (0.62 - HEADS[kind].spout * 0.4), side, mix(0.24, 0.36, r[3]), look, r.slice(4));
      pen.in(x, y, -side * size, size, 0, (p) => drawGargoyle(p, kind, r.slice(3), look));
    };

    let behind: (() => void)[] = [];
    for (let row = Math.floor((-halfY - 0.7) / ROW - shiftY); (row + shiftY) * ROW < halfY + 0.75; row++) {
      const roofs: { roof: Roof; col: number }[] = [];
      for (let col = Math.floor((-halfX - 0.4) / CELL - shiftX) - 1; (col + shiftX) * CELL < halfX + 0.4; col++) roofs.push({ roof: roofAt(col, row), col });
      roofs.sort((a, b) => Number(b.roof.kind === 'mansard') - Number(a.roof.kind === 'mansard') || a.roof.tall - b.roof.tall || a.col - b.col);
      for (const { roof, col } of roofs) drawRoof(roof, col, row);
      for (const draw of behind) draw();
      behind = roofs.map(({ col }) => () => drawGuard(col, row));
    }
    for (const draw of behind) draw();

    // ── Rain ──
    const mesh = 0.13;
    const rain = withAlpha(night ? white : lerpColor(cool, white, 0.8), night ? 0.5 : 0.75);
    if (pen.fine < 0.0055) {
      for (let row = Math.floor(-halfY / mesh) - 1; row * mesh < halfY; row++) {
        for (let col = Math.floor(-halfX / mesh) - 1; col * mesh < halfX + mesh; col++) {
          const r = rolls(place(4, col, row), 3);
          const [x, y, long] = [(col + r[0]) * mesh, (row + r[1]) * mesh, mix(0.035, 0.085, r[2])];
          pen.line([[x, y], [x - long * 0.22, y + long]], rain, 0.0026);
        }
      }
    }
    ctx.restore();
  },
};
