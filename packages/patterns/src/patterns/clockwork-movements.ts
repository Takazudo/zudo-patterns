import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gearSize', label: 'Gear Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'finish', label: 'Finish (stripes and grain)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rad = (degrees: number) => (degrees / 180) * Math.PI;

function fill(ctx: Ctx, color: string, trace: Trace, rule: CanvasFillRule = 'nonzero') {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill(rule);
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const disc = (x: number, y: number, r: number): Trace => (ctx) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

/** Colours of one movement. The unit of length is the radius of its plate. */
interface Watch {
  ctx: Ctx;
  plate: string;
  bridge: string;
  gold: string;
  rose: string;
  steel: string;
  ruby: string;
  screw: string;
  dark: string;
  pale: string;
  finish: number;
  /** One pixel. */
  px: number;
}

// ── Gears that fit ──────────────────────────────────────────────────────────

/** Pitch diameter for each tooth. Two gears fit only when they share it. */
const MODULE = 0.0225;

interface Gear {
  x: number;
  y: number;
  teeth: number;
  /** Angle of the first tooth. */
  turn: number;
}
const reach = ({ teeth }: Pick<Gear, 'teeth'>) => (teeth * MODULE) / 2;

/** Place a gear so that it meshes with `gear`, in the direction `angle` from it. */
function mesh(gear: Gear, teeth: number, angle: number): Gear {
  const [r0, r1] = [reach(gear), reach({ teeth })];
  const pitch = Math.PI * MODULE;
  return {
    x: gear.x + Math.cos(angle) * (r0 + r1),
    y: gear.y + Math.sin(angle) * (r0 + r1),
    teeth,
    turn: angle + Math.PI - ((gear.turn - angle) * r0 + pitch / 2) / r1,
  };
}
/** Another gear on the same arbor. */
const onArbor = ({ x, y }: Gear, teeth: number, turn: number): Gear => ({ x, y, teeth, turn });

const toothed = ({ x, y, teeth, turn }: Gear, grow = 0): Trace => (ctx) => {
  const r = reach({ teeth });
  const [tip, root] = [r + MODULE * 0.82 + grow, r - MODULE * 0.92 + grow];
  const step = TAU / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = turn + i * step;
    const at = (t: number, d: number) => ctx.lineTo(x + Math.cos(a + t * step) * d, y + Math.sin(a + t * step) * d);
    at(-0.29, root);
    at(-0.24, r);
    at(-0.12, tip);
    at(0.12, tip);
    at(0.24, r);
    at(0.29, root);
  }
  ctx.closePath();
};

/** Openings between the spokes of a wheel. */
const openings = (x: number, y: number, outer: number, inner: number, spokes: number, width: number, turn: number, curl = 0): Trace => (ctx) => {
  for (let i = 0; i < spokes; i++) {
    const [from, to] = [turn + (i / spokes) * TAU, turn + ((i + 1) / spokes) * TAU];
    const [wo, wi] = [width / 2 / outer, width / 2 / inner];
    const [a0, a1, b0, b1] = [from + wo + curl, to - wo + curl, from + wi, to - wi];
    if (b1 <= b0) continue;
    ctx.moveTo(x + Math.cos(a0) * outer, y + Math.sin(a0) * outer);
    ctx.arc(x, y, outer, a0, a1);
    const mid = (a: number, b: number, bend: number) => [x + Math.cos((a + b) / 2 + bend) * ((outer + inner) / 2), y + Math.sin((a + b) / 2 + bend) * ((outer + inner) / 2)] as const;
    const [mx, my] = mid(a1, b1, -curl * 0.4);
    ctx.quadraticCurveTo(mx, my, x + Math.cos(b1) * inner, y + Math.sin(b1) * inner);
    ctx.arc(x, y, inner, b1, b0, true);
    const [nx, ny] = mid(a0, b0, -curl * 0.4);
    ctx.quadraticCurveTo(nx, ny, x + Math.cos(a0) * outer, y + Math.sin(a0) * outer);
    ctx.closePath();
  }
};

interface Look {
  color: string;
  spokes?: number;
  curl?: number;
  /** Rings and a spiral cut on a full disc. */
  snail?: boolean;
}

function drawGear(w: Watch, gear: Gear, { color, spokes = 0, curl = 0, snail }: Look) {
  const { ctx, dark, pale, px } = w;
  const r = reach(gear);
  const { x, y } = gear;
  const edge = lerpColor(color, dark, 0.55);
  const hair = Math.max(0.0075, px * 0.75);
  const rim = Math.max(0.045, r * 0.2);
  const hub = Math.max(0.045, r * 0.27);
  const open = spokes > 0 && r - MODULE - rim > hub * 1.25;
  const holes = open ? openings(x, y, r - MODULE - rim, hub, spokes, Math.max(0.034, r * 0.15), gear.turn, curl) : null;
  const all = (lift: number): Trace => (c) => {
    c.save();
    c.translate(lift * 0.4, lift);
    toothed(gear)(c);
    holes?.(c);
    c.restore();
  };
  fill(ctx, withAlpha(dark, 0.34), all(0.022), 'evenodd');
  fill(ctx, color, all(0), 'evenodd');
  if (px * 260 < 1.6) stroke(ctx, edge, hair, all(0));
  const light = lerpColor(color, pale, 0.45);
  stroke(ctx, light, Math.max(0.011, px * 0.8), (c) => {
    c.arc(x, y, r - MODULE * 1.35, 0, TAU);
  });
  if (open) {
    stroke(ctx, lerpColor(color, dark, 0.25), hair, disc(x, y, r - MODULE - rim * 0.78));
  } else if (snail && r / px > 9) {
    for (const [share, wide] of [[0.74, 0.1], [0.5, 0.07]]) stroke(ctx, lerpColor(color, dark, 0.2), r * wide, disc(x, y, r * share));
    // Two opposite glints, as on turned metal
    ctx.save();
    ctx.beginPath();
    disc(x, y, r - MODULE * 1.8)(ctx);
    ctx.clip();
    fill(ctx, withAlpha(pale, 0.18 + 0.2 * w.finish), (c) => {
      for (const s of [0, Math.PI]) {
        c.moveTo(x, y);
        c.arc(x, y, r * 1.1, -0.95 + s, -0.5 + s);
        c.closePath();
      }
    });
    ctx.restore();
  }
}

function drawPinion(w: Watch, gear: Gear) {
  drawGear(w, gear, { color: w.steel });
  fill(w.ctx, lerpColor(w.steel, w.dark, 0.45), disc(gear.x, gear.y, reach(gear) * 0.34));
}

// ── Screws, jewels and bridges ──────────────────────────────────────────────

function drawScrew({ ctx, screw, dark, pale, px }: Watch, x: number, y: number, r: number, turn: number) {
  const size = Math.max(r, px * 1.6);
  fill(ctx, withAlpha(dark, 0.4), disc(x, y, size * 1.3));
  fill(ctx, screw, disc(x, y, size));
  if (size / px < 2.4) return;
  fill(ctx, lerpColor(screw, pale, 0.4), (c) => {
    c.arc(x, y, size, turn - 2.2, turn - 0.94);
    c.closePath();
  });
  stroke(ctx, lerpColor(screw, dark, 0.7), size * 0.3, (c) => {
    c.moveTo(x - Math.cos(turn) * size * 0.85, y - Math.sin(turn) * size * 0.85);
    c.lineTo(x + Math.cos(turn) * size * 0.85, y + Math.sin(turn) * size * 0.85);
  });
}

function drawJewel({ ctx, gold, ruby, dark, pale, px }: Watch, x: number, y: number, r: number) {
  fill(ctx, lerpColor(gold, dark, 0.4), disc(x, y, r * 1.62));
  fill(ctx, lerpColor(gold, pale, 0.25), disc(x, y, r * 1.45));
  fill(ctx, ruby, disc(x, y, r));
  if (r / px < 2) return;
  fill(ctx, lerpColor(ruby, dark, 0.6), disc(x, y, r * 0.3));
  fill(ctx, lerpColor(ruby, pale, 0.65), disc(x - r * 0.38, y - r * 0.4, r * 0.24));
}

/** Flat metal with a bevelled edge and fine parallel stripes. */
function drawPlate(w: Watch, trace: Trace, slant: number, color = w.bridge) {
  const { ctx, dark, pale, finish, px } = w;
  ctx.save();
  ctx.translate(0.01, 0.026);
  fill(ctx, withAlpha(dark, 0.36), trace);
  ctx.restore();
  fill(ctx, color, trace);
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  ctx.rotate(slant);
  const wide = Math.max(0.062, px * 3);
  const shade = lerpColor(color, dark, 0.05 + finish * 0.16);
  const shine = lerpColor(color, pale, 0.1 + finish * 0.5);
  for (let i = -Math.ceil(1.1 / wide); i <= Math.ceil(1.1 / wide); i++) {
    ctx.fillStyle = shade;
    ctx.fillRect(i * wide, -1.2, wide * 0.52, 2.4);
    ctx.fillStyle = shine;
    ctx.fillRect(i * wide + wide * 0.52, -1.2, wide * 0.13, 2.4);
  }
  ctx.rotate(-slant);
  stroke(ctx, lerpColor(color, pale, 0.72), Math.max(0.034, px * 1.6), trace);
  ctx.restore();
  stroke(ctx, lerpColor(color, dark, 0.6), Math.max(0.0085, px * 0.8), trace);
}

/** A finger that reaches from the rim to the pivot of one wheel. */
const finger = (x: number, y: number, angle: number, far: number, tip: number, foot: number): Trace => (ctx) => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const long = (() => {
    // Where the finger meets the circle with radius `far`
    const dot = x * c + y * s;
    return -dot + Math.sqrt(Math.max(0, dot * dot - (x * x + y * y) + far * far));
  })();
  const at = (u: number, v: number): Dot => [x + c * u - s * v, y + s * u + c * v];
  const [a, b, d, e] = [at(long * 0.5, -tip * 0.72), at(long, -foot), at(long, foot), at(long * 0.5, tip * 0.72)];
  ctx.arc(x, y, tip, angle + 0.75, angle - 0.75 + TAU);
  ctx.quadraticCurveTo(a[0], a[1], b[0], b[1]);
  const [m, n] = [at(long + 0.03, -foot * 0.4), at(long + 0.03, foot * 0.4)];
  ctx.bezierCurveTo(m[0], m[1], n[0], n[1], d[0], d[1]);
  ctx.quadraticCurveTo(e[0], e[1], x + Math.cos(angle + 0.75) * tip, y + Math.sin(angle + 0.75) * tip);
  ctx.closePath();
};

// ── Balance wheel, its spring and the escapement ────────────────────────────

function drawBalance(w: Watch, x: number, y: number, r: number, turn: number) {
  const { ctx, gold, dark, pale, screw, steel, px } = w;
  const rim = r * 0.13;
  const wheel = (lift: number): Trace => (c) => {
    c.save();
    c.translate(lift * 0.4, lift);
    disc(x, y, r)(c);
    openings(x, y, r - rim, r * 0.14, 3, r * 0.11, turn)(c);
    c.restore();
  };
  // Timing screws around the rim
  const count = 14;
  for (let i = 0; i < count; i++) {
    const t = turn + ((i + 0.5) / count) * TAU;
    ctx.save();
    ctx.translate(x + Math.cos(t) * r, y + Math.sin(t) * r);
    ctx.rotate(t);
    fill(ctx, lerpColor(gold, dark, 0.5), (c) => c.rect(-r * 0.03, -r * 0.052, r * 0.125, r * 0.104));
    fill(ctx, lerpColor(gold, pale, 0.3), (c) => c.rect(-r * 0.03, -r * 0.034, r * 0.1, r * 0.062));
    ctx.restore();
  }
  fill(ctx, withAlpha(dark, 0.34), wheel(0.03), 'evenodd');
  fill(ctx, gold, wheel(0), 'evenodd');
  stroke(ctx, lerpColor(gold, dark, 0.55), Math.max(0.008, px * 0.75), wheel(0));
  stroke(ctx, lerpColor(gold, pale, 0.55), Math.max(0.014, px), disc(x, y, r - rim * 0.45));
  // Hairspring
  const [from, to] = [r * 0.15, r * 0.7];
  const turns = Math.max(3, Math.min(8, Math.floor((to - from) / Math.max(r * 0.068, px * 2.6))));
  const coil = (extra: number, color: string) => stroke(ctx, color, extra, (c) => {
    const steps = turns * 40;
    for (let i = 0; i <= steps; i++) {
      const t = turn + (i / 40) * TAU;
      const d = mix(from, to, i / steps);
      c.lineTo(x + Math.cos(t) * d, y + Math.sin(t) * d);
    }
  });
  const wire = Math.max(r * 0.022, px * 1.05);
  coil(wire, contrastingColor(w.plate, [screw, steel, pale, dark], 1.7));
  fill(ctx, steel, disc(x, y, r * 0.16));
  fill(ctx, lerpColor(steel, dark, 0.4), disc(x, y, r * 0.1));
}

/** Escape wheel with hooked teeth, and the lever that swings to the balance. */
function drawEscapement(w: Watch, x: number, y: number, r: number, bx: number, by: number) {
  const { ctx, steel, gold, dark, pale, ruby, px } = w;
  const angle = Math.atan2(by - y, bx - x);
  const long = Math.hypot(bx - x, by - y);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const lever: Trace = (c) => {
    c.moveTo(r * 0.72, -r * 1.02);
    c.quadraticCurveTo(r * 1.9, -r * 0.5, long * 0.8, -r * 0.12);
    c.lineTo(long * 0.92, -r * 0.3);
    c.lineTo(long * 0.92, r * 0.3);
    c.lineTo(long * 0.8, r * 0.12);
    c.quadraticCurveTo(r * 1.9, r * 0.5, r * 0.72, r * 1.02);
    c.lineTo(r * 0.98, r * 1.08);
    c.quadraticCurveTo(r * 1.2, r * 0.5, r * 1.5, 0);
    c.quadraticCurveTo(r * 1.2, -r * 0.5, r * 0.98, -r * 1.08);
    c.closePath();
  };
  fill(ctx, steel, lever);
  stroke(ctx, lerpColor(steel, dark, 0.55), Math.max(0.007, px * 0.7), lever);
  for (const s of [-1, 1]) fill(ctx, ruby, (c) => c.rect(r * 0.66, s * r * 0.98 - r * 0.1, r * 0.34, r * 0.2));
  ctx.restore();
  const teeth = 15;
  const wheel: Trace = (c) => {
    for (let i = 0; i < teeth; i++) {
      const t = (i / teeth) * TAU;
      c.lineTo(x + Math.cos(t) * r, y + Math.sin(t) * r);
      c.lineTo(x + Math.cos(t + 0.06) * r, y + Math.sin(t + 0.06) * r);
      c.lineTo(x + Math.cos(t + 0.16) * r * 0.74, y + Math.sin(t + 0.16) * r * 0.74);
      c.lineTo(x + Math.cos(t + 0.36) * r * 0.74, y + Math.sin(t + 0.36) * r * 0.74);
    }
    c.closePath();
    openings(x, y, r * 0.58, r * 0.24, 4, r * 0.14, 0.4)(c);
  };
  fill(ctx, lerpColor(gold, pale, 0.3), wheel, 'evenodd');
  stroke(ctx, lerpColor(gold, dark, 0.55), Math.max(0.007, px * 0.7), wheel);
}

// ── Movements ───────────────────────────────────────────────────────────────

function mainPlate(w: Watch, roll: readonly number[]) {
  const { ctx, plate, dark, pale, finish, px } = w;
  fill(ctx, plate, disc(0, 0, 1));
  const cell = 0.115;
  if (cell / px > 9) {
    // Round grain, each spot over the one before it
    ctx.save();
    ctx.beginPath();
    disc(0, 0, 0.95)(ctx);
    ctx.clip();
    for (let row = -9; row <= 9; row++) {
      for (let col = -9; col <= 9; col++) {
        const [x, y] = [(col + (row & 1) * 0.5) * cell, row * cell * 0.86];
        if (Math.hypot(x, y) > 1.02) continue;
        fill(ctx, lerpColor(plate, (row + col) & 1 ? pale : dark, 0.05 + finish * 0.07), disc(x, y, cell * 0.62));
        stroke(ctx, lerpColor(plate, dark, 0.08 + finish * 0.16), Math.max(0.006, px * 0.6), disc(x, y, cell * 0.62));
      }
    }
    ctx.restore();
  }
  stroke(ctx, lerpColor(plate, pale, 0.35), 0.026, disc(0, 0, 0.965));
  stroke(ctx, lerpColor(plate, dark, 0.45), 0.012, disc(0, 0, 0.94));
  for (let i = 0; i < 3; i++) {
    const t = roll[3] * TAU + (i / 3) * TAU;
    fill(ctx, lerpColor(plate, dark, 0.5), disc(Math.cos(t) * 0.86, Math.sin(t) * 0.86, 0.022));
  }
}

function classic(w: Watch, roll: readonly number[]) {
  const { ctx, plate, gold, rose, steel, dark } = w;
  mainPlate(w, roll);
  const center: Gear = { x: 0.08, y: 0, teeth: 27, turn: roll[4] };
  const centerPinion = onArbor(center, 7, 0.2);
  const barrel = mesh(centerPinion, 35, rad(-74));
  const thirdPinion = mesh(center, 7, rad(25));
  const third = onArbor(thirdPinion, 21, roll[5]);
  const fourthPinion = mesh(third, 7, rad(96));
  const fourth = onArbor(fourthPinion, 17, roll[6]);
  const escapePinion = mesh(fourth, 6, rad(172));
  const [bx, by, br] = [-0.47, 0.37, 0.355];
  fill(ctx, lerpColor(plate, dark, 0.42), disc(bx, by, br * 1.13));
  stroke(ctx, lerpColor(plate, dark, 0.65), 0.014, disc(bx, by, br * 1.13));
  drawEscapement(w, escapePinion.x, escapePinion.y, 0.135, bx, by);
  drawPinion(w, escapePinion);
  drawGear(w, fourth, { color: gold, spokes: 4 });
  drawPinion(w, fourthPinion);
  drawGear(w, third, { color: rose, spokes: 5 });
  drawPinion(w, thirdPinion);
  drawGear(w, center, { color: gold, spokes: 5 });
  drawPinion(w, centerPinion);
  drawGear(w, barrel, { color: lerpColor(gold, dark, 0.14), snail: true });

  const slant = rad(24);
  const out = ({ x, y }: Gear) => Math.atan2(y, x);
  const fingers: [Gear, number][] = [[third, out(third) - 0.06], [fourth, out(fourth)], [escapePinion, out(escapePinion) + 0.05]];
  for (const [gear, angle] of fingers) drawPlate(w, finger(gear.x, gear.y, angle, 0.9, 0.074, 0.1), slant);
  const bridge: Trace = (c) => {
    c.moveTo(-0.9, -0.16);
    c.bezierCurveTo(-0.66, 0.02, -0.34, -0.2, -0.07, -0.03);
    c.bezierCurveTo(-0.06, 0.18, 0.2, 0.2, 0.235, 0.02);
    c.bezierCurveTo(0.42, -0.14, 0.62, 0.06, 0.912, 0.0);
    c.arc(0, 0, 0.912, 0, Math.PI + 0.176, true);
    c.closePath();
  };
  drawPlate(w, bridge, slant);
  const ratchet = onArbor(barrel, 23, roll[7]);
  const crown = mesh(ratchet, 14, rad(29));
  drawGear(w, crown, { color: steel, snail: true });
  drawGear(w, ratchet, { color: steel, snail: true });
  drawScrew(w, ratchet.x, ratchet.y, 0.075, roll[0] * 3);
  drawScrew(w, crown.x, crown.y, 0.048, roll[1] * 3);
  for (const [x, y, t] of [[-0.72, -0.24, 0.5], [-0.38, -0.7, 1.6], [0.74, -0.02, 2.4], [-0.2, -0.17, 0.9]]) drawScrew(w, x, y, 0.04, t + roll[2] * 3);
  drawJewel(w, center.x, center.y, 0.042);
  drawJewel(w, -0.44, -0.42, 0.034);
  for (const [gear, angle] of fingers) {
    drawJewel(w, gear.x, gear.y, 0.031);
    drawScrew(w, Math.cos(angle) * 0.8 + gear.x * 0.02, Math.sin(angle) * 0.8 + gear.y * 0.02, 0.036, angle + roll[4] * 3);
  }
  drawBalance(w, bx, by, br, roll[1] * TAU);
  const cock = Math.atan2(by, bx);
  drawPlate(w, finger(bx, by, cock, 0.92, 0.085, 0.17), slant);
  stroke(ctx, w.screw, 0.018, (c) => {
    c.moveTo(bx, by);
    c.lineTo(bx + Math.cos(cock - 1.1) * 0.17, by + Math.sin(cock - 1.1) * 0.17);
  });
  drawJewel(w, bx, by, 0.045);
  drawScrew(w, Math.cos(cock) * 0.81, Math.sin(cock) * 0.81, 0.044, roll[3] * 3);
  return Math.atan2(crown.y, crown.x);
}

/** Two barrels drive a turning cage. Every wheel lies open and touches the next one. */
function caged(w: Watch, roll: readonly number[]) {
  const { ctx, plate, gold, rose, steel, dark, screw } = w;
  mainPlate(w, roll);
  const left: Gear = { x: -0.41, y: -0.35, teeth: 33, turn: roll[4] };
  const [sum, across] = [reach(left) + reach({ teeth: 12 }), 0.41];
  const middle = mesh(left, 12, Math.asin(Math.sqrt(sum * sum - across * across) / sum));
  const right = mesh(middle, 33, Math.atan2(left.y - middle.y, across));
  const ring = mesh(middle, 34, Math.PI / 2);
  const helper = mesh(left, 15, rad(116));
  const second = mesh(right, 15, rad(64));
  const small = [mesh(helper, 9, rad(62)), mesh(second, 9, rad(118))];
  fill(ctx, lerpColor(plate, dark, 0.45), disc(ring.x, ring.y, reach(ring) + 0.045));
  for (const gear of small) drawGear(w, gear, { color: steel });
  for (const gear of [helper, second]) drawGear(w, gear, { color: rose, spokes: 4 });
  drawGear(w, left, { color: gold, spokes: 6, curl: 0.35 });
  drawGear(w, right, { color: gold, spokes: 6, curl: -0.35 });
  drawGear(w, middle, { color: steel, snail: true });

  // The cage
  const hub = reach(ring);
  const ringed: Trace = (c) => {
    toothed(ring)(c);
    disc(ring.x, ring.y, hub - 0.062)(c);
  };
  fill(ctx, steel, ringed, 'evenodd');
  stroke(ctx, lerpColor(steel, dark, 0.55), Math.max(0.008, w.px * 0.75), ringed);
  drawBalance(w, ring.x, ring.y, hub * 0.72, roll[1] * TAU);
  const turn = roll[2] * TAU;
  const arms: Trace = (c) => {
    for (let i = 0; i < 3; i++) {
      const t = turn + (i / 3) * TAU;
      const at = (d: number, v: number): Dot => [ring.x + Math.cos(t) * d - Math.sin(t) * v, ring.y + Math.sin(t) * d + Math.cos(t) * v];
      const [a, b, m, d, e] = [at(0.03, -0.05), at(hub - 0.03, -0.026), at(hub * 0.45, -0.014), at(hub - 0.03, 0.026), at(0.03, 0.05)];
      const n = at(hub * 0.45, 0.014);
      c.moveTo(a[0], a[1]);
      c.quadraticCurveTo(m[0], m[1], b[0], b[1]);
      c.lineTo(d[0], d[1]);
      c.quadraticCurveTo(n[0], n[1], e[0], e[1]);
      c.closePath();
    }
  };
  fill(ctx, screw, arms);
  for (let i = 0; i < 3; i++) drawScrew(w, ring.x + Math.cos(turn + (i / 3) * TAU) * (hub - 0.035), ring.y + Math.sin(turn + (i / 3) * TAU) * (hub - 0.035), 0.024, turn);

  // Arched bridges over the barrels, and one that carries both ends of the middle.
  const slant = rad(-28);
  for (const s of [-1, 1]) {
    drawPlate(w, finger(s * 0.41, -0.35, s < 0 ? Math.PI + rad(41) : -rad(41), 0.91, 0.1, 0.16), slant * s);
  }
  drawPlate(w, (c) => {
    c.moveTo(-0.16, -0.9);
    c.quadraticCurveTo(0, -0.94, 0.16, -0.9);
    c.quadraticCurveTo(0.07, -0.6, 0.075, -0.12);
    c.arc(0, middle.y, 0.085, -0.5, Math.PI + 0.5);
    c.quadraticCurveTo(-0.07, -0.6, -0.16, -0.9);
    c.closePath();
  }, slant);
  drawJewel(w, 0, middle.y, 0.036);
  drawScrew(w, 0, -0.8, 0.044, roll[5] * 3);
  for (const s of [-1, 1]) {
    drawScrew(w, s * 0.41, -0.35, 0.052, roll[6] * 3);
    const t = s < 0 ? Math.PI + rad(41) : -rad(41);
    drawScrew(w, Math.cos(t) * 0.82, Math.sin(t) * 0.82, 0.038, roll[7] * 3);
  }
  for (const gear of [helper, second]) drawJewel(w, gear.x, gear.y, 0.03);
  for (const gear of small) drawScrew(w, gear.x, gear.y, 0.032, roll[0] * 3);
  drawJewel(w, ring.x, ring.y, 0.042);
  return -Math.PI / 2;
}

/** The case around a movement, with a crown and sometimes a bow. */
function drawCase(w: Watch, crownAt: number, metal: string, pocket: boolean) {
  const { ctx, dark, pale, px } = w;
  ctx.save();
  ctx.rotate(crownAt);
  const edge = lerpColor(metal, dark, 0.55);
  if (pocket) {
    stroke(ctx, edge, 0.085, disc(1.34, 0, 0.13));
    stroke(ctx, metal, 0.058, disc(1.34, 0, 0.13));
  }
  fill(ctx, lerpColor(metal, dark, 0.35), (c) => c.rect(1.04, -0.05, 0.1, 0.1));
  fill(ctx, metal, (c) => c.roundRect(1.12, -0.105, 0.13, 0.21, 0.03));
  stroke(ctx, edge, Math.max(0.012, px * 0.7), (c) => {
    for (let i = -3; i <= 3; i++) {
      c.moveTo(1.13, i * 0.028);
      c.lineTo(1.24, i * 0.028);
    }
  });
  ctx.restore();
  fill(ctx, withAlpha(dark, 0.22), disc(0.02, 0.05, 1.1));
  fill(ctx, edge, disc(0, 0, 1.1));
  fill(ctx, metal, disc(0, 0, 1.085));
  fill(ctx, lerpColor(metal, pale, 0.5), (c) => {
    c.arc(0, 0, 1.075, rad(195), rad(285));
    c.arc(0, 0, 1.03, rad(285), rad(195), true);
    c.closePath();
  });
  fill(ctx, edge, disc(0, 0, 1.012));
}

// scheme-mode: semantic — bg as the bench, the most golden foreground for wheels, red for jewels, blue for screws
export const clockworkMovements: PatternGenerator = {
  name: 'clockwork-movements',
  displayName: 'Clockwork Movements',
  description:
    'The inside of mechanical watches: brass gears whose teeth really mesh, a swinging balance wheel with its spiral hairspring, striped bridges, blue screws and red jewels, with loose wheels and springs around them. Watchmaking, steampunk.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gearSize = getParam(options, paramDefs, 'gearSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const finish = getParam(options, paramDefs, 'finish');
    const granularity = getParam(options, paramDefs, 'granularity');

    // ── Colours ──
    const glow = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.2);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => glow(p) - glow(q));
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.35);
    let dark = lerpColor(sorted[0], '#000000', 0.15);
    for (let i = 0; i < 6 && contrastRatio(dark, pale) < 7; i++) dark = lerpColor(dark, '#000000', 0.25);
    const rich = pool.length > 2;
    const only = pool[0];
    const gold = rich ? nearestHue(pool, 42) : lerpColor(pale, only, 0.42);
    const rose = rich ? nearestHue(withoutColor(pool, gold), 14) : lerpColor(pale, only, 0.62);
    const steel = lerpColor(pale, dark, 0.2);
    const ruby = rich ? nearestHue(withoutColor(pool, gold), 352) : only;
    const strong = pool.filter((color) => {
      const channels = hexToRgb(color);
      return Math.max(...channels) - Math.min(...channels) >= 60;
    });
    const blue = rich ? nearestHue(strong.length > 0 ? withoutColor(strong, gold) : pool, 215) : lerpColor(only, dark, 0.35);
    /** Plates are deep, so wheels shine on them. */
    const plates = (rich ? withoutColor(pool, gold) : [lerpColor(dark, only, 0.3), lerpColor(dark, only, 0.62), lerpColor(dark, pale, 0.3)]).map((color) => {
      let deep = color;
      for (let i = 0; i < 12 && contrastRatio(deep, gold) < 2.1; i++) deep = lerpColor(deep, dark, 0.16);
      return deep;
    });

    // One large movement always lies near the middle, and the rest keep clear of it.
    const unit = Math.min(width, height) / granularity;
    const place = rolls(rand, 3);
    const hero = { x: width / 2 + mix(-0.24, 0.24, place[0]) * unit, y: height / 2 + mix(-0.07, 0.07, place[1]) * unit, r: 0.43 * gearSize * unit };
    const items = [
      ...tossLayout(rand, {
        width,
        height,
        granularity,
        gap: 0.014,
        tiers: [
          { radius: 0.4 * gearSize, jitter: 0.1 },
          { radius: 0.16 * gearSize, jitter: 0.2, fill: mix(0.4, 1, crowding) },
          { radius: 0.058 * gearSize, jitter: 0.3, fill: mix(0.2, 0.95, crowding) },
          { radius: 0.02, jitter: 0.3, fill: mix(0.04, 0.5, crowding) },
        ],
        accept: (x, y, r) => Math.hypot(x - hero.x, y - hero.y) > r + hero.r + 0.014 * unit,
      }),
      { ...hero, rotation: 0, tier: 0, rand: forkRand(rand) },
    ];

    const watchOf = (roll: readonly number[], r: number): Watch => {
      const plate = pick(plates, roll[8]);
      return {
        ctx,
        plate,
        bridge: roll[9] < 0.6 ? lerpColor(pale, plate, 0.24) : lerpColor(gold, pale, 0.5),
        gold,
        rose: contrastRatio(rose, plate) < 1.35 ? lerpColor(rose, pale, 0.4) : rose,
        steel,
        ruby,
        screw: contrastRatio(blue, plate) < 1.4 ? lerpColor(blue, pale, 0.3) : blue,
        dark,
        pale,
        finish,
        px: 1 / r,
      };
    };
    const onBench = (color: string) => (contrastRatio(color, bg) < 1.35 ? lerpColor(color, dark, 0.3) : color);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    for (const item of [...items].reverse()) {
      const { x, y, r, rotation, tier } = item;
      const roll = rolls(item.rand, 14);
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0 || (tier === 1 && roll[10] < 0.42)) {
        const pocket = roll[11] < 0.3;
        const size = (r / 1.1) * (pocket ? 0.94 : 1);
        ctx.scale(size, size);
        const w = watchOf(roll, size);
        const type = roll[12] < 0.62 ? classic : caged;
        ctx.rotate((roll[13] - 0.5) * 1.5);
        if (roll[2] < 0.4) ctx.scale(-1, 1);
        const metal = onBench(roll[7] < 0.5 ? gold : steel);
        const at = type === classic ? rad(-25) : -Math.PI / 2;
        drawCase(w, at, metal, pocket);
        type(w, roll);
      } else if (tier === 1) {
        ctx.rotate(rotation);
        const w = { ...watchOf(roll, r), plate: bg };
        const [a, b] = [onBench(gold), onBench(pick([rose, steel, blue], roll[1]))];
        if (roll[0] < 0.5) {
          // Two or three loose wheels that mesh. The teeth are as large as in a movement.
          const zoom = r / 0.72;
          ctx.scale(zoom, zoom);
          const tone = { ...w, px: 1 / zoom };
          const first: Gear = { x: -0.24, y: 0.05, teeth: 34, turn: roll[4] };
          const next = mesh(first, 18, rad(-14));
          const last = mesh(next, 12, rad(-118));
          drawGear(tone, first, { color: a, spokes: 5, curl: roll[3] < 0.5 ? 0.3 : 0 });
          drawGear(tone, next, { color: b, spokes: 4 });
          drawGear(tone, last, { color: onBench(steel) });
          drawScrew(tone, first.x, first.y, 0.06, roll[5] * 3);
          drawJewel(tone, next.x, next.y, 0.036);
          drawScrew(tone, last.x, last.y, 0.036, roll[6] * 3);
        } else if (roll[0] < 0.75) {
          ctx.scale(r, r);
          drawBalance({ ...w, gold: a }, 0, 0, 0.86, 0);
          drawJewel(w, 0, 0, 0.09);
        } else {
          // Barrel with its mainspring
          ctx.scale(r, r);
          fill(ctx, withAlpha(dark, 0.25), disc(0.02, 0.06, 0.94));
          fill(ctx, lerpColor(a, dark, 0.45), disc(0, 0, 0.94));
          fill(ctx, a, disc(0, 0, 0.91));
          fill(ctx, lerpColor(a, dark, 0.6), disc(0, 0, 0.77));
          stroke(ctx, steel, 0.045, (c) => {
            for (let i = 0; i <= 260; i++) {
              const t = (i / 40) * TAU;
              const d = mix(0.16, 0.74, (i / 260) ** 0.8);
              c.lineTo(Math.cos(t) * d, Math.sin(t) * d);
            }
          });
          fill(ctx, steel, disc(0, 0, 0.17));
          fill(ctx, dark, (c) => c.rect(-0.055, -0.055, 0.11, 0.11));
        }
      } else if (tier === 2) {
        ctx.rotate(rotation);
        const kind = roll[0];
        const color = onBench(pick([gold, rose, steel, gold, blue], roll[1]));
        const w = { ...watchOf(roll, r), plate: bg };
        if (kind < 0.42) {
          const teeth = pick([14, 18, 22], roll[2]);
          const zoom = (r * 0.92) / reach({ teeth: teeth + 1.6 });
          ctx.scale(zoom, zoom);
          drawGear({ ...w, px: 1 / zoom }, { x: 0, y: 0, teeth, turn: 0 }, { color, spokes: teeth > 14 ? 4 : 0 });
          fill(ctx, bg, disc(0, 0, reach({ teeth }) * 0.16));
        } else if (kind < 0.62) {
          ctx.scale(r, r);
          drawScrew({ ...w, screw: onBench(blue) }, 0, 0, 0.62, 0.6);
        } else if (kind < 0.74) {
          ctx.scale(r, r);
          drawJewel(w, 0, 0, 0.44);
        } else if (kind < 0.88) {
          // Watch hand
          ctx.scale(r, r);
          const hand = onBench(roll[3] < 0.5 ? blue : gold);
          fill(ctx, hand, (c) => {
            c.moveTo(-0.62, -0.09);
            c.lineTo(0.1, -0.06);
            c.quadraticCurveTo(0.35, -0.3, 0.6, -0.05);
            c.lineTo(1.15, 0);
            c.lineTo(0.6, 0.05);
            c.quadraticCurveTo(0.35, 0.3, 0.1, 0.06);
            c.lineTo(-0.62, 0.09);
            c.closePath();
            disc(-0.72, 0, 0.23)(c);
          });
          fill(ctx, bg, disc(-0.72, 0, 0.09));
          fill(ctx, bg, disc(0.35, 0, 0.09));
        } else {
          // A loose hairspring
          ctx.scale(r, r);
          stroke(ctx, onBench(blue), Math.max(0.07, 1 / r), (c) => {
            for (let i = 0; i <= 160; i++) {
              const t = (i / 40) * TAU;
              const d = mix(0.12, 0.9, i / 160);
              c.lineTo(Math.cos(t) * d, Math.sin(t) * d);
            }
          });
        }
      } else if (r >= 1.6) {
        ctx.scale(r, r);
        const w = { ...watchOf(roll, r), plate: bg };
        if (roll[0] < 0.6) drawScrew({ ...w, screw: onBench(pick([blue, gold, steel], roll[1])) }, 0, 0, 0.6, rotation);
        else drawJewel(w, 0, 0, 0.42);
      }
      ctx.restore();
    }
  },
};
