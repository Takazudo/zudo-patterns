import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, traceClosedPath, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frameSize', label: 'Frame Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'subjectMix', label: 'Subject Mix (one to many)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'echo', label: 'Earlier Poses', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Joint = readonly [x: number, y: number, r: number];
const TAU = Math.PI * 2;
const RAD = Math.PI / 180;
/** Frames in one full cycle of every subject. */
const STEPS = 10;

/** One pose: silhouette pieces from back to front. The ground is y = 0, up is negative, heading right. */
interface Piece {
  /** far limbs, the body itself, or the small coloured part */
  tone: 'far' | 'body' | 'accent';
  chain?: readonly Joint[];
  outline?: readonly Point[];
  smooth?: boolean;
  /** Set off from what lies behind by a thin line. */
  edge?: boolean;
}
type Pose = readonly Piece[];

/** Smooth value of a repeating motion at `phase`, given as pairs of phase and value. */
function cycle(keys: readonly (readonly [number, number])[], phase: number): number {
  const at = phase - Math.floor(phase);
  const n = keys.length;
  let i = n - 1;
  while (i > 0 && keys[i][0] > at) i--;
  const key = (k: number): [number, number] => {
    const turns = Math.floor(k / n);
    const [when, value] = keys[wrapIndex(k, n)];
    return [when + turns, value];
  };
  const [k0, k1, k2, k3] = [key(i - 1), key(i), key(i + 1), key(i + 2)];
  const span = k2[0] - k1[0];
  const t = (at - k1[0]) / span;
  const m1 = ((k2[1] - k0[1]) / (k2[0] - k0[0])) * span;
  const m2 = ((k3[1] - k1[1]) / (k3[0] - k1[0])) * span;
  return (
    (2 * t ** 3 - 3 * t * t + 1) * k1[1] + (t ** 3 - 2 * t * t + t) * m1 + (-2 * t ** 3 + 3 * t * t) * k2[1] + (t ** 3 - t * t) * m2
  );
}
const tenths = (...values: number[]) => values.map((value, i) => [i / values.length, value] as const);

/** The point `length` away in the direction `angle`: 0 is straight down, positive swings forward. */
const reach = ([x, y]: readonly number[], angle: number, length: number): [number, number] => [
  x + Math.sin(angle * RAD) * length,
  y + Math.cos(angle * RAD) * length,
];

/** Moves a pose so that its lowest point is `lift` above the ground. */
function stand(pieces: Piece[], lift: number): Pose {
  let low = -Infinity;
  for (const { chain, outline } of pieces) {
    for (const [, y, r] of chain ?? []) low = Math.max(low, y + r);
    for (const { y } of outline ?? []) low = Math.max(low, y);
  }
  const dy = -low - lift;
  return pieces.map((piece) => ({
    ...piece,
    chain: piece.chain?.map(([x, y, r]) => [x, y + dy, r] as const),
    outline: piece.outline?.map(({ x, y }) => ({ x, y: y + dy })),
  }));
}

// ── People ──────────────────────────────────────────────────────────────────

interface Body {
  /** Lean of the trunk; positive is forward. */
  lean: number;
  /** Thigh, shin, foot; near leg first. Angles against straight down, the foot against the ground. */
  legs: readonly (readonly [number, number, number])[];
  /** Upper arm and forearm; near arm first. */
  arms: readonly (readonly [number, number])[];
  nod?: number;
}

function person({ lean, legs, arms, nod = 0 }: Body): Piece[] {
  const hip = [0, 0] as const;
  const chest = reach(hip, 180 - lean, 0.2);
  const neck = reach(hip, 180 - lean, 0.285);
  const head = reach(neck, 180 - lean - nod, 0.115);
  const leg = ([thigh, shin, pitch]: readonly [number, number, number], tone: Piece['tone']): Piece[] => {
    const knee = reach(hip, thigh, 0.235);
    const calf = reach(knee, shin, 0.08);
    const ankle = reach(knee, shin, 0.225);
    const [c, s] = [Math.cos(pitch * RAD), Math.sin(pitch * RAD)];
    const shoe = ([[-0.035, -0.02], [-0.04, 0.03], [0.1, 0.034], [0.112, 0.012], [0.04, -0.03]] as const).map(([x, y]) => ({
      x: ankle[0] + x * c - y * s,
      y: ankle[1] + x * s + y * c,
    }));
    return [
      { tone, chain: [[...reach(hip, thigh, 0.015), 0.058], [...reach(hip, thigh, 0.1), 0.055], [...knee, 0.034]] },
      { tone, chain: [[...knee, 0.034], [...calf, 0.039], [...ankle, 0.02]] },
      { tone, outline: shoe },
    ];
  };
  const arm = ([upper, fore]: readonly [number, number], tone: Piece['tone']): Piece[] => {
    const shoulder = reach(neck, -lean, 0.035);
    const elbow = reach(shoulder, upper, 0.15);
    const wrist = reach(elbow, fore, 0.13);
    return [
      { tone, chain: [[...shoulder, 0.037], [...elbow, 0.025]], edge: tone === 'body' },
      { tone, chain: [[...elbow, 0.026], [...wrist, 0.017], [...reach(wrist, fore, 0.02), 0.022]], edge: tone === 'body' },
      { tone, chain: [[...shoulder, 0.037], [...elbow, 0.025]] },
    ];
  };
  const shorts = (thigh: number): Piece => ({ tone: 'accent', chain: [[...hip, 0.059], [...reach(hip, thigh, 0.095), 0.06]] });
  const face = lean + nod;
  const profile = (x: number, y: number): Point => ({
    x: head[0] + x * Math.cos(face * RAD) - y * Math.sin(face * RAD),
    y: head[1] + x * Math.sin(face * RAD) + y * Math.cos(face * RAD),
  });
  return [
    ...arm(arms[1], 'far'),
    ...leg(legs[1], 'far'),
    { tone: 'body', chain: [[...neck, 0.03], [...reach(neck, 180 - lean - nod, 0.06), 0.028]] },
    { tone: 'body', outline: [profile(-0.056, -0.008), profile(-0.04, -0.055), profile(0.012, -0.066), profile(0.047, -0.035), profile(0.063, 0.008), profile(0.049, 0.018), profile(0.041, 0.052), profile(0, 0.054), profile(-0.04, 0.045)], smooth: true },
    { tone: 'body', chain: [[...neck, 0.044], [...chest, 0.07], [...reach(hip, 180 - lean, 0.09), 0.053], [...hip, 0.055]] },
    ...leg(legs[0], 'body'),
    shorts(legs[1][0]),
    shorts(legs[0][0]),
    { tone: 'accent', chain: [[...hip, 0.059], [...reach(hip, 180 - lean, 0.03), 0.055]] },
    ...arm(arms[0], 'body'),
  ];
}

const RUN = {
  // Foot strike at 0, toe-off at 0.4, knee drive at 0.8.
  thigh: tenths(32, 22, 8, -9, -24, -15, 12, 42, 60, 50),
  knee: tenths(14, 36, 38, 27, 14, 50, 100, 112, 82, 34),
  pitch: tenths(-10, 0, 0, 24, 62, 90, 84, 48, 14, -8),
};

function runner(phase: number): Pose {
  const leg = (at: number) => {
    const thigh = cycle(RUN.thigh, at);
    return [thigh, thigh - cycle(RUN.knee, at), cycle(RUN.pitch, at)] as const;
  };
  const arm = (at: number) => {
    const swing = Math.cos((at - 0.4) * TAU);
    const upper = -14 + 50 * swing;
    return [upper, upper + 88 + 24 * swing] as const;
  };
  const half = (phase * 2) % 1;
  return stand(
    person({ lean: 11, legs: [leg(phase), leg(phase + 0.5)], arms: [arm(phase), arm(phase + 0.5)], nod: -5 }),
    half > 0.76 ? 0.05 * Math.sin(((half - 0.76) / 0.24) * Math.PI) : 0,
  );
}

/** A standing leap over nothing: crouch, stretch, tuck, land. Trunk, legs, arms, height. */
const LEAP: readonly (Body & { lift: number })[] = [
  { lean: 6, legs: [[4, 0, 0], [-3, -6, 0]], arms: [[10, 24], [4, 20]], lift: 0 },
  { lean: 34, legs: [[52, -26, 0], [46, -30, 0]], arms: [[-58, -44], [-66, -52]], lift: 0 },
  { lean: 46, legs: [[72, -38, 8], [66, -40, 10]], arms: [[-74, -62], [-84, -72]], lift: 0 },
  { lean: 22, legs: [[-6, -28, 58], [-14, -34, 62]], arms: [[128, 142], [118, 134]], lift: 0.01 },
  { lean: 10, legs: [[-16, -40, 78], [-26, -58, 84]], arms: [[160, 166], [150, 158]], lift: 0.2 },
  { lean: 16, legs: [[62, -34, 34], [48, -46, 42]], arms: [[134, 120], [124, 112]], lift: 0.36 },
  { lean: 30, legs: [[100, 18, -6], [92, 6, 0]], arms: [[96, 88], [104, 96]], lift: 0.36 },
  { lean: 32, legs: [[78, 34, -24], [70, 26, -20]], arms: [[62, 74], [72, 80]], lift: 0.14 },
  { lean: 44, legs: [[84, -30, 0], [76, -36, 0]], arms: [[70, 84], [58, 76]], lift: 0 },
  { lean: 22, legs: [[34, -18, 0], [28, -22, 0]], arms: [[30, 52], [20, 44]], lift: 0 },
];
const jumper = (phase: number): Pose => {
  const { lift, ...body } = LEAP[wrapIndex(Math.round(phase * STEPS), STEPS)];
  return stand(person(body), lift);
};

/** A cartwheel, seen from the front. */
function acrobat(phase: number): Pose {
  const turn = phase * 360;
  const hip = [0, 0] as const;
  const split = 34 + 10 * Math.cos(phase * 2 * TAU);
  const chest = reach(hip, 180 + turn, 0.22);
  const neck = reach(hip, 180 + turn, 0.3);
  const head = reach(hip, 180 + turn, 0.405);
  const leg = (side: number, tone: Piece['tone']): Piece[] => {
    const root = reach(hip, 90 * side + turn, 0.035);
    const angle = side * split + turn;
    const knee = reach(root, angle, 0.24);
    const ankle = reach(knee, angle, 0.225);
    return [
      { tone, chain: [[...root, 0.06], [...reach(root, angle, 0.1), 0.055], [...knee, 0.036]] },
      { tone, chain: [[...knee, 0.036], [...reach(knee, angle, 0.08), 0.04], [...ankle, 0.021], [...reach(ankle, angle + side * 14, 0.075), 0.018]] },
      { tone: 'accent', chain: [[...root, 0.064], [...reach(root, angle, 0.07), 0.062]] },
    ];
  };
  const arm = (side: number): Piece => {
    const shoulder = reach(neck, 90 * side + turn, 0.055);
    const angle = 180 - side * 26 + turn;
    const elbow = reach(shoulder, angle, 0.15);
    const wrist = reach(elbow, angle, 0.14);
    return { tone: 'body', chain: [[...shoulder, 0.036], [...elbow, 0.026], [...wrist, 0.017], [...reach(wrist, angle, 0.03), 0.022]] };
  };
  return stand(
    [
      arm(-1),
      arm(1),
      { tone: 'body', chain: [[...neck, 0.03], [...reach(neck, 180 + turn, 0.05), 0.027]] },
      { tone: 'body', chain: [[...head, 0.059], [...reach(head, 180 + turn, 0.016), 0.058]] },
      ...leg(-1, 'body'),
      ...leg(1, 'body'),
      { tone: 'body', chain: [[...neck, 0.05], [...chest, 0.07], [...reach(hip, 180 + turn, 0.09), 0.052], [...hip, 0.062]] },
      { tone: 'accent', chain: [[...reach(hip, 180 + turn, 0.02), 0.062], [...hip, 0.066]] },
    ],
    0,
  );
}

// ── Horse and rider at a gallop ─────────────────────────────────────────────

const GAIT = [0, 0.12, 0.25, 0.4, 0.55, 0.7, 0.85];
const gait = (...values: number[]) => values.map((value, i) => [GAIT[i], value] as const);
/** Segment angles from the hoof's landing on: ground contact until 0.25, then the swing forward. */
const FORE = [
  { length: 0.27, r: [0.075, 0.034], angle: gait(32, 2, -34, -18, 22, 52, 56) },
  { length: 0.2, r: [0.034, 0.021], angle: gait(30, 0, -40, -104, -92, -42, 30) },
  { length: 0.09, r: [0.022, 0.024], angle: gait(50, 30, -58, -150, -128, -80, 20) },
];
const HIND = [
  { length: 0.25, r: [0.125, 0.07], angle: gait(42, 14, -14, -4, 24, 50, 58) },
  { length: 0.27, r: [0.07, 0.032], angle: gait(-12, -38, -52, -78, -70, -46, -16) },
  { length: 0.23, r: [0.032, 0.022], angle: gait(28, 0, -34, -62, -18, 14, 42) },
  { length: 0.09, r: [0.022, 0.025], angle: gait(48, 24, -60, -118, -76, -24, 40) },
];

function horse(phase: number): Pose {
  const pitch = 4.5 * Math.sin((phase - 0.12) * TAU);
  const bob = 9 * Math.sin((phase - 0.2) * TAU);
  const [c, s] = [Math.cos(pitch * RAD), Math.sin(pitch * RAD)];
  const at = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c];
  const point = (x: number, y: number): Point => {
    const [px, py] = at(x, y);
    return { x: px, y: py };
  };
  const leg = (root: [number, number], segments: typeof FORE, when: number, tone: Piece['tone']): Piece[] => {
    let from = root;
    return segments.map(({ length, r, angle }, i) => {
      const to = reach(from, cycle(angle, when), length);
      const chain: Joint[] = [[...from, r[0]], [...to, r[1]]];
      if (i === segments.length - 1) chain.push([...reach(to, cycle(angle, when) + 24, 0.022), 0.028]);
      from = to;
      return { tone, chain };
    });
  };
  // Neck and head turn about the withers.
  const poll = reach(at(0.27, -0.12), 128 + bob, 0.44);
  const down = 52 + bob * 0.7;
  const muzzle = reach(poll, down, 0.27);
  const ear = reach(poll, 172 + bob, 0.085);
  const nape = reach(at(0.16, -0.17), 128 + bob, 0.2);
  const wave = Math.sin(phase * TAU);
  const tail = at(-0.47, -0.17);
  const seat = at(-0.02, -0.33);
  const shoulder = reach(seat, 118 + bob * 0.3, 0.235);
  const cap = reach(shoulder, 124 + bob * 0.4, 0.1);
  const knee = reach(seat, 58, 0.17);
  return stand(
    [
      ...leg(at(-0.3, 0.02), HIND, phase + 0.88, 'far'),
      ...leg(at(0.27, 0.06), FORE, phase + 0.54, 'far'),
      { tone: 'body', chain: [[...tail, 0.035], [tail[0] - 0.12, tail[1] - 0.02 + wave * 0.02, 0.05], [tail[0] - 0.27, tail[1] + 0.05 + wave * 0.05, 0.045], [tail[0] - 0.4, tail[1] + 0.12 + wave * 0.09, 0.012]] },
      { tone: 'body', chain: [[...at(0.24, -0.02), 0.165], [...reach(at(0.27, -0.1), 128 + bob, 0.22), 0.095], [...poll, 0.062]] },
      { tone: 'body', chain: [[...poll, 0.066], [...reach(poll, down, 0.12), 0.055], [...muzzle, 0.036]] },
      { tone: 'body', chain: [[...reach(poll, 150 + bob, 0.03), 0.03], [...ear, 0.008]] },
      { tone: 'accent', chain: [[...at(0.12, -0.19), 0.02], [...nape, 0.035], [...reach(poll, 190 + bob, 0.05), 0.026]] },
      {
        tone: 'body',
        smooth: true,
        outline: [point(-0.48, -0.06), point(-0.44, -0.18), point(-0.28, -0.22), point(-0.05, -0.165), point(0.16, -0.21), point(0.34, -0.12), point(0.41, 0.02), point(0.32, 0.15), point(0.05, 0.185), point(-0.18, 0.14), point(-0.4, 0.08)],
      },
      ...leg(at(-0.33, -0.02), HIND, phase, 'body'),
      ...leg(at(0.24, 0.04), FORE, phase + 0.66, 'body'),
      { tone: 'accent', chain: [[...at(-0.1, -0.17), 0.035], [...at(0.1, -0.18), 0.03]] },
      { tone: 'body', chain: [[...seat, 0.058], [...knee, 0.034], [...reach(knee, -28, 0.15), 0.02], [...reach(reach(knee, -28, 0.15), 70, 0.06), 0.018]] },
      { tone: 'accent', chain: [[...seat, 0.056], [...shoulder, 0.052]] },
      { tone: 'accent', chain: [[...shoulder, 0.03], [...reach(shoulder, 40, 0.12), 0.022], [...reach(reach(shoulder, 40, 0.12), 96, 0.12), 0.018]] },
      { tone: 'body', chain: [[...cap, 0.05], [...reach(cap, 100, 0.03), 0.03]] },
      { tone: 'accent', chain: [[...reach(cap, 186, 0.016), 0.05], [...reach(reach(cap, 170, 0.02), 96, 0.055), 0.012]] },
    ],
    phase > 0.74 ? 0.07 * Math.sin(((phase - 0.74) / 0.26) * Math.PI) : 0,
  );
}

// ── Bird ────────────────────────────────────────────────────────────────────

function bird(phase: number): Pose {
  // Down for the first half, folded up again in the second.
  const beat = Math.cos(phase * TAU);
  const fold = Math.max(0, Math.sin((phase - 0.5) * TAU));
  const y0 = -0.62 + 0.05 * beat;
  const wing = (rootX: number, long: number, tone: Piece['tone']): Piece[] => {
    const up = (beat * 0.96 + 0.1) * long;
    const root = { x: rootX, y: y0 - 0.035 };
    const wrist = { x: rootX + 0.13 - fold * 0.05, y: root.y - up * (0.4 - fold * 0.05) };
    const sweep = 0.07 + fold * 0.28 - (1 - Math.abs(beat)) * 0.1 * (fold > 0 ? 0 : 1);
    const span = up * (0.62 - fold * 0.22);
    const pieces: Piece[] = [];
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      // Long outer feathers fan out from the wrist, the inner ones close the gap to the body.
      const base = { x: wrist.x - t * 0.14, y: wrist.y + (root.y - wrist.y) * t * 0.72 };
      const tip = { x: wrist.x - sweep - t * 0.27, y: wrist.y - span * (1 - t * 0.92) - Math.sign(up) * t * 0.02 };
      const mid = { x: (base.x + tip.x) / 2 + 0.035, y: (base.y + tip.y) / 2 };
      pieces.push({ tone, chain: [[base.x, base.y, 0.045], [mid.x, mid.y, 0.036], [tip.x, tip.y, 0.012]] });
    }
    pieces.push({
      tone,
      outline: [
        { x: root.x + 0.13, y: root.y + 0.02 },
        { x: wrist.x + 0.045, y: wrist.y },
        { x: wrist.x - 0.02, y: wrist.y - Math.sign(up) * 0.035 },
        { x: wrist.x - 0.2, y: wrist.y + (root.y - wrist.y) * 0.62 },
        { x: root.x - 0.17, y: root.y + 0.04 },
      ],
    });
    return pieces;
  };
  const spread = 0.05 + 0.05 * Math.max(0, -beat);
  return [
    ...wing(0.1, 0.5, 'far'),
    { tone: 'body', outline: [{ x: -0.2, y: y0 - 0.03 }, { x: -0.52, y: y0 - spread + 0.02 }, { x: -0.55, y: y0 + 0.03 }, { x: -0.52, y: y0 + spread + 0.05 }, { x: -0.2, y: y0 + 0.05 }] },
    { tone: 'accent', outline: [{ x: 0.42, y: y0 - 0.115 }, { x: 0.53, y: y0 - 0.075 }, { x: 0.42, y: y0 - 0.055 }] },
    { tone: 'body', chain: [[-0.24, y0, 0.042], [-0.06, y0 + 0.012, 0.098], [0.1, y0 - 0.004, 0.105], [0.24, y0 - 0.045, 0.07], [0.36, y0 - 0.085, 0.062]] },
    { tone: 'accent', chain: [[0.2, y0 - 0.02, 0.058], [0.245, y0 - 0.05, 0.05]] },
    ...wing(0.03, 0.56, 'body'),
  ];
}

interface Subject {
  pose: (phase: number) => Pose;
  /** Size of the figure and width of its frame, both against the height of the frame. */
  scale: number;
  wide: number;
  /** How far the body travels between two frames, in its own units. */
  stride: number;
}
const SUBJECTS: readonly Subject[] = [
  { pose: runner, scale: 0.84, wide: 0.94, stride: 0.15 },
  { pose: horse, scale: 0.6, wide: 1.22, stride: 0.17 },
  { pose: bird, scale: 0.84, wide: 1.12, stride: 0.12 },
  { pose: jumper, scale: 0.66, wide: 0.94, stride: 0.13 },
  { pose: acrobat, scale: 0.78, wide: 1.0, stride: 0.14 },
];
const POSES = new Map<string, Pose>();
function poseOf(subject: number, step: number): Pose {
  const index = wrapIndex(step, STEPS);
  const key = `${subject},${index}`;
  let pose = POSES.get(key);
  if (!pose) POSES.set(key, (pose = SUBJECTS[subject].pose(index / STEPS)));
  return pose;
}

function drawPose(ctx: Ctx, pose: Pose, colors: Record<Piece['tone'], string>, ground?: string) {
  for (const { tone, chain, outline, smooth = false, edge } of pose) {
    ctx.fillStyle = colors[tone];
    if (outline) {
      ctx.beginPath();
      traceClosedPath(ctx, outline, smooth);
      ctx.fill();
    }
    if (!chain) continue;
    if (edge && ground) {
      ctx.strokeStyle = ground;
      ctx.lineCap = 'round';
      ctx.lineWidth = chain[0][2] * 2 + 0.026;
      ctx.beginPath();
      for (const [x, y] of chain) ctx.lineTo(x, y);
      ctx.stroke();
    }
    chain.forEach(([x, y, r], i) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
      const next = chain[i + 1];
      if (!next) return;
      const [x2, y2, r2] = next;
      const d = Math.hypot(x2 - x, y2 - y);
      if (d <= Math.abs(r - r2)) return;
      // Outer tangents of the two circles
      const along = Math.atan2(y2 - y, x2 - x);
      const open = Math.acos((r - r2) / d);
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(along + open) * r, y + Math.sin(along + open) * r);
      ctx.lineTo(x2 + Math.cos(along + open) * r2, y2 + Math.sin(along + open) * r2);
      ctx.lineTo(x2 + Math.cos(along - open) * r2, y2 + Math.sin(along - open) * r2);
      ctx.lineTo(x + Math.cos(along - open) * r, y + Math.sin(along - open) * r);
      ctx.fill();
    });
  }
}

/** Heights of the strips, as shares of the canvas's short side. */
const HEIGHTS = [[0.44, 0.235, 0.31], [0.44, 0.31, 0.235]];

// scheme-mode: semantic — bg page, each strip a palette colour, its figure in the colour that stands out most
export const motionStudyFrames: PatternGenerator = {
  name: 'motion-study-frames',
  displayName: 'Motion Study Frames',
  description:
    'Film strips that show movement step by step: a runner, a galloping horse with rider, a flying bird, a long jump and a cartwheel, as silhouettes on a measured grid with faint earlier poses. Early motion photography.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frameSize = getParam(options, paramDefs, 'frameSize');
    const subjectMix = getParam(options, paramDefs, 'subjectMix');
    const echo = getParam(options, paramDefs, 'echo');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const pool = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const seen = pool.length > 0 ? pool : fgColors;
    const ink = seen.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const panels = [...withoutColor(seen, ink), lerpColor(bg, ink, 0.1)];
    if (seen.length === 1) panels.splice(0, panels.length, ink, lerpColor(bg, ink, 0.14));
    const unit = (Math.min(width, height) / granularity) * frameSize;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    const lead = Math.floor(whole() * SUBJECTS.length);
    const turn = 1 + Math.floor(whole() * (SUBJECTS.length - 1));
    const tone = Math.floor(whole() * panels.length);
    const heights = HEIGHTS[whole() < 0.5 ? 0 : 1];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const drawStrip = (row: number, top: number, high: number) => {
      const random = place(0, row);
      const [mix, slide, first, mirror, accentRoll] = Array.from({ length: 5 }, random);
      const subject = wrapIndex(lead + (mix < subjectMix || row === 0 ? row * turn : 0), SUBJECTS.length);
      const { scale, wide, stride } = SUBJECTS[subject];
      const panel = panels[wrapIndex(tone + row, panels.length)];
      const figure = contrastingColor(panel, [ink, bg], 4.2);
      const accents = withoutColor(withoutColor(seen, panel), figure).filter((color) => contrastRatio(color, figure) >= 1.5 && contrastRatio(color, panel) >= 1.35);
      const accent = accents.length > 0 ? accents[Math.floor(accentRoll * accents.length)] : lerpColor(figure, panel, 0.42);
      const colors = { body: figure, far: lerpColor(figure, panel, 0.3), accent };
      const heading = mirror < 0.28 ? -1 : 1;
      const [w, gap] = [wide * high, 0.022];
      const pixel = 1 / unit;
      const ground = top + high * 0.86;
      const count = Math.ceil(reachX / (w + gap)) + 1;
      const offset = Math.floor(first * STEPS);
      const steps = high * unit < 90 ? 1 : Math.floor(1 + echo * 2.6);

      for (let i = -count; i <= count; i++) {
        const left = (i + slide - 0.5) * (w + gap) - w / 2;
        if (left > reachX || left + w < -reachX) continue;
        const step = heading * i + offset;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(left, top, w, high, high * 0.035);
        ctx.clip();
        ctx.fillStyle = panel;
        ctx.fillRect(left, top, w, high);
        // Measured backdrop, the same in every frame
        const cell = high / 9;
        const middle = left + w / 2;
        for (const [every, share, line] of [[1, 0.13, 0.0022], [3, 0.26, 0.0042]]) {
          if (every === 1 && cell * unit < 9) continue;
          ctx.strokeStyle = lerpColor(panel, figure, share);
          ctx.lineWidth = Math.max(line, pixel * 0.8);
          ctx.beginPath();
          for (let k = 0; k * cell * every < w / 2; k++) {
            for (const side of [-1, 1]) {
              ctx.moveTo(middle + side * k * cell * every, top);
              ctx.lineTo(middle + side * k * cell * every, ground);
            }
          }
          for (let y = ground; y > top; y -= cell * every) {
            ctx.moveTo(left, y);
            ctx.lineTo(left + w, y);
          }
          ctx.stroke();
        }
        ctx.fillStyle = lerpColor(panel, figure, 0.2);
        ctx.fillRect(left, ground, w, high);
        // The figure, over the faint poses before it
        ctx.translate(middle, ground);
        ctx.scale(high * scale * heading, high * scale);
        for (let back = steps; back >= 0; back--) {
          const strength = (0.1 + 0.36 * echo) * (1 - (back - 1) / (steps + 0.6));
          const veil = (color: string) => lerpColor(panel, color, strength);
          ctx.save();
          ctx.translate(-back * stride + (steps * stride) / 4, 0);
          drawPose(ctx, poseOf(subject, step - back), back === 0 ? colors : { body: veil(figure), far: veil(figure), accent: veil(figure) }, back === 0 ? panel : undefined);
          ctx.restore();
        }
        ctx.restore();

        // Ten marks under each frame count the steps.
        const mark = (w * 0.62) / STEPS;
        if (mark * unit > 2.4) {
          for (let k = 0; k < STEPS; k++) {
            const here = k === wrapIndex(step, STEPS);
            ctx.fillStyle = here ? figure : lerpColor(lerpColor(panel, figure, 0.2), figure, 0.3);
            const h = high * (here ? 0.052 : 0.026);
            ctx.fillRect(left + w * 0.19 + (heading > 0 ? k : STEPS - 1 - k) * mark + mark * 0.2, top + high * 0.93 - h / 2, mark * 0.6, h);
          }
        }
      }
    };

    const heightOf = (row: number) => heights[wrapIndex(row, heights.length)];
    const between = 0.034;
    const first = -heightOf(0) / 2 + (whole() - 0.5) * 0.2;
    for (let row = 0, top = first; top < reachY; row++) {
      drawStrip(row, top, heightOf(row));
      top += heightOf(row) + between;
    }
    for (let row = -1, bottom = first - between; bottom > -reachY; row--) {
      drawStrip(row, bottom - heightOf(row), heightOf(row));
      bottom -= heightOf(row) + between;
    }
    ctx.restore();
  },
};
