import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkRand, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'armSpan', label: 'Arm Span', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tiers', label: 'Tiers', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'shapeMix', label: 'Shape Mix (one kind to all kinds)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Kind = 'leaf' | 'disc' | 'moon' | 'fish' | 'petal' | 'bird' | 'ring' | 'drop' | 'star';

const KINDS: readonly Kind[] = ['leaf', 'disc', 'moon', 'fish', 'petal', 'bird', 'leaf', 'ring', 'fish', 'drop', 'moon', 'star'];
/** Kinds that carry a whole mobile on their own. */
const THEMES: readonly Kind[] = ['leaf', 'fish', 'petal', 'disc', 'moon', 'bird'];
/** Half width, height and area of each kind at size 1, hanging from its highest point. */
const BULK: Record<Kind, readonly [number, number, number]> = {
  leaf: [0.72, 2.3, 1.9],
  disc: [1, 2, 3.14],
  moon: [0.95, 2, 1.8],
  fish: [1.6, 1.5, 2],
  petal: [1.16, 2, 2.3],
  bird: [1.75, 1.5, 1.7],
  ring: [1, 2, 1.9],
  drop: [0.75, 2.1, 2],
  star: [1.05, 2.05, 1.9],
};

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Pen {
  /** Set while the shadow is drawn, in place of every other colour. */
  flat: string | null;
  wire: string;
  thread: string;
  halo: string;
  /** One pixel: threads and wires never get much thinner. */
  pixel: number;
}

/** Something that hangs from a thread at 0, 0. */
interface Hanging {
  weight: number;
  boxes: Box[];
  draw: (ctx: Ctx, pen: Pen) => void;
}

function pick<T>(items: readonly T[], roll: number): T {
  return items[Math.min(items.length - 1, Math.floor(roll * items.length))];
}

const mix = (from: number, to: number, t: number) => from + (to - from) * t;
const moved = (boxes: readonly Box[], x: number, y: number): Box[] =>
  boxes.map((b) => ({ left: b.left + x, right: b.right + x, top: b.top + y, bottom: b.bottom + y }));
const collide = (a: readonly Box[], b: readonly Box[], gap: number) =>
  a.some((p) => b.some((q) => p.left < q.right + gap && q.left < p.right + gap && p.top < q.bottom + gap && q.top < p.bottom + gap));

function traceShape(ctx: Ctx, kind: Kind) {
  ctx.beginPath();
  if (kind === 'leaf') {
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(0.85, 0.45, 1, 1.45, 0.06, 2.3);
    ctx.bezierCurveTo(-0.92, 1.6, -0.9, 0.55, 0, 0);
  } else if (kind === 'disc' || kind === 'ring') {
    ctx.arc(0, 1, 1, 0, TAU);
    if (kind === 'ring') {
      ctx.closePath();
      ctx.moveTo(0.6, 1.12);
      ctx.arc(0, 1.12, 0.6, 0, TAU, true);
    }
  } else if (kind === 'moon') {
    ctx.moveTo(0.18, 0);
    ctx.bezierCurveTo(-1.35, 0.1, -1.35, 2, 0.3, 2);
    ctx.bezierCurveTo(0.65, 2, 0.95, 1.8, 1.02, 1.55);
    ctx.bezierCurveTo(-0.25, 1.85, -0.55, 0.6, 0.18, 0);
  } else if (kind === 'fish') {
    ctx.moveTo(1.55, 0.86);
    ctx.bezierCurveTo(1.1, 0.2, 0.4, 0.1, 0.1, 0.16);
    ctx.lineTo(-0.12, -0.02);
    ctx.quadraticCurveTo(-0.42, 0.08, -0.45, 0.36);
    ctx.quadraticCurveTo(-0.72, 0.5, -0.98, 0.72);
    ctx.lineTo(-1.6, 0.22);
    ctx.quadraticCurveTo(-1.38, 0.8, -1.55, 1.42);
    ctx.lineTo(-0.98, 0.98);
    ctx.bezierCurveTo(-0.4, 1.55, 0.9, 1.65, 1.55, 0.86);
  } else if (kind === 'petal') {
    ctx.moveTo(0.02, 0);
    ctx.bezierCurveTo(0.5, 0.05, 1.2, 1.15, 1.16, 1.68);
    ctx.bezierCurveTo(1.1, 2.18, 0.42, 1.95, 0.02, 1.72);
    ctx.bezierCurveTo(-0.45, 1.46, -1.12, 1.62, -1.14, 1.12);
    ctx.bezierCurveTo(-1.14, 0.72, -0.4, -0.02, 0.02, 0);
  } else if (kind === 'bird') {
    ctx.moveTo(1.72, 0.5);
    ctx.lineTo(1.38, 0.36);
    ctx.bezierCurveTo(1.18, 0.12, 0.85, 0.2, 0.72, 0.46);
    ctx.bezierCurveTo(0.35, 0.56, 0.2, 0.42, -0.02, 0);
    ctx.bezierCurveTo(-0.5, 0.05, -0.95, 0.3, -1.2, 0.1);
    ctx.bezierCurveTo(-1.05, 0.5, -0.85, 0.72, -0.62, 0.82);
    ctx.lineTo(-1.7, 1.02);
    ctx.lineTo(-1.4, 1.22);
    ctx.lineTo(-1.62, 1.48);
    ctx.bezierCurveTo(-0.6, 1.4, -0.3, 1.4, 0.05, 1.42);
    ctx.bezierCurveTo(0.85, 1.42, 1.3, 1.05, 1.36, 0.66);
  } else if (kind === 'drop') {
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(0.2, 0.6, 0.76, 0.9, 0.76, 1.38);
    ctx.bezierCurveTo(0.76, 2.35, -0.76, 2.35, -0.76, 1.38);
    ctx.bezierCurveTo(-0.76, 0.9, -0.2, 0.6, 0, 0);
  } else {
    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * TAU - Math.PI / 2;
      const r = i % 2 ? 0.52 : 1.08;
      ctx.lineTo(Math.cos(angle) * r, 1.08 + Math.sin(angle) * r);
    }
  }
  ctx.closePath();
}

/** Cut-out details inside a shape: a few lines and dots in one contrasting colour. */
function drawDetail(ctx: Ctx, kind: Kind, style: number, color: string) {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  if (kind === 'leaf') {
    ctx.moveTo(0, 0.22);
    ctx.quadraticCurveTo(0.12, 1.1, 0.04, 1.95);
    for (let i = 0; i < 4; i++) {
      const y = 0.62 + i * 0.34;
      const side = 0.42 - Math.abs(i - 1.2) * 0.09;
      ctx.moveTo(0.07, y + 0.12);
      ctx.lineTo(side, y - 0.1);
      ctx.moveTo(0.07, y + 0.12);
      ctx.lineTo(-side, y - 0.1);
    }
    ctx.stroke();
  } else if (kind === 'disc') {
    if (style < 0.35) {
      ctx.arc(0, 1, 0.42, 0, TAU);
      ctx.fill();
    } else if (style < 0.7) {
      ctx.lineWidth = 0.14;
      ctx.arc(0, 1, 0.62, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 1, 0.2, 0, TAU);
      ctx.fill();
    } else {
      ctx.arc(0, 1, 0.84, 0.35, 0.35 + Math.PI);
      ctx.fill();
    }
  } else if (kind === 'moon') {
    ctx.arc(-0.62, 0.86, 0.1, 0, TAU);
    ctx.moveTo(-0.32, 1.38);
    ctx.arc(-0.42, 1.38, 0.15, 0, TAU);
    ctx.moveTo(-0.32, 0.5);
    ctx.arc(-0.38, 0.5, 0.075, 0, TAU);
    ctx.fill();
  } else if (kind === 'fish') {
    ctx.arc(1.02, 0.72, 0.105, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0.42, 0.86, 0.36, -0.95, 0.95);
    if (style < 0.6) {
      for (const x of [0.02, -0.38]) {
        ctx.moveTo(x + 0.2, 0.5);
        ctx.quadraticCurveTo(x + 0.36, 0.86, x + 0.2, 1.2);
      }
    } else {
      ctx.moveTo(0.3, 0.88);
      ctx.lineTo(-0.72, 0.86);
    }
    ctx.stroke();
  } else if (kind === 'petal') {
    if (style < 0.5) {
      ctx.lineWidth = 0.13;
      ctx.moveTo(-0.72, 1.14);
      ctx.bezierCurveTo(-0.4, 0.72, -0.1, 0.5, 0.06, 0.5);
      ctx.bezierCurveTo(0.3, 0.6, 0.6, 1.05, 0.76, 1.42);
      ctx.stroke();
    } else {
      ctx.arc(0.06, 0.98, 0.3, 0, TAU);
      ctx.fill();
    }
  } else if (kind === 'bird') {
    ctx.arc(1.12, 0.48, 0.075, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-0.5, 0.86);
    ctx.quadraticCurveTo(0.1, 1.12, 0.52, 0.72);
    ctx.stroke();
  } else if (kind === 'drop') {
    ctx.lineWidth = 0.12;
    ctx.arc(0, 1.38, 0.42, 0.3, 1.75);
    ctx.stroke();
  } else if (kind === 'star') {
    ctx.arc(0, 1.08, 0.24, 0, TAU);
    ctx.fill();
  }
}

interface ShapeLook {
  kind: Kind;
  size: number;
  /** Seen width: 1 from the front, near 0 from the edge, negative from behind. */
  turn: number;
  sway: number;
  style: number;
  color: string;
  detail: string;
}

function hangShape({ kind, size, turn, sway, style, color, detail }: ShapeLook): Hanging {
  const [half, tall, area] = BULK[kind];
  const w = half * size * Math.max(0.16, Math.abs(turn));
  const drop = size * 0.16;
  return {
    weight: area * size * size,
    boxes: [{ left: -w, right: w, top: -0.004, bottom: drop + tall * size }],
    draw(ctx, pen) {
      const place = () => {
        ctx.translate(0, drop);
        ctx.rotate(sway);
        ctx.scale(size * turn, size);
      };
      ctx.save();
      place();
      traceShape(ctx, kind);
      ctx.restore();
      ctx.lineJoin = 'round';
      if (pen.flat === null) {
        ctx.strokeStyle = pen.halo;
        ctx.lineWidth = 0.014;
        ctx.stroke();
      }
      ctx.fillStyle = pen.flat ?? color;
      ctx.fill();
      if (pen.flat === null && Math.abs(turn) > 0.3) {
        ctx.save();
        ctx.clip();
        place();
        drawDetail(ctx, kind, style, detail);
        ctx.restore();
      }
      // The eye the thread is tied to.
      ctx.strokeStyle = pen.flat ?? pen.wire;
      ctx.lineWidth = Math.max(0.0045, pen.pixel * 0.8);
      ctx.beginPath();
      ctx.arc(0, drop * 0.5, drop * 0.5, 0, TAU);
      ctx.stroke();
    },
  };
}

function drawThread(ctx: Ctx, pen: Pen, x: number, from: number, to: number) {
  ctx.strokeStyle = pen.flat ?? pen.thread;
  ctx.lineWidth = Math.max(0.0036, pen.pixel * 0.7);
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(x, from);
  ctx.lineTo(x, to);
  ctx.stroke();
}

function shrinkTo(item: Hanging, scale: number): Hanging {
  if (scale >= 1) return item;
  return {
    weight: item.weight * scale * scale,
    boxes: item.boxes.map((b) => ({ left: b.left * scale, right: b.right * scale, top: b.top * scale, bottom: b.bottom * scale })),
    draw(ctx, pen) {
      ctx.save();
      ctx.scale(scale, scale);
      item.draw(ctx, pen);
      ctx.restore();
    },
  };
}

/** Two things on one arm, tied up exactly where their weights balance. */
function hangArm(a: Hanging, b: Hanging, span: number, threads: readonly [number, number], tilt: number): Hanging {
  const share = b.weight / (a.weight + b.weight);
  const gap = 0.022;
  const eye = 0.012;
  let length = span;
  const lines = [...threads];
  const ends = () => {
    const [xa, xb] = [-length * share, length * (1 - share)];
    const bow = (x: number) => eye + 0.02 + length * 0.16 * (x / length) ** 2 + x * tilt;
    return [{ x: xa, y: bow(xa) }, { x: xb, y: bow(xb) }] as const;
  };
  const place = (side: 0 | 1) => {
    const end = ends()[side];
    const own = side === 0 ? a : b;
    const top = end.y + lines[side];
    return [...moved(own.boxes, end.x, top), { left: end.x - 0.004, right: end.x + 0.004, top: end.y, bottom: top }];
  };
  // Let the heavier side down where the two would touch, then spread the arm.
  const heavy = share > 0.5 ? 1 : 0;
  for (let i = 0; i < 40 && collide(place(0), place(1), gap); i++) {
    if (i % 4 < 2 && lines[heavy] < 0.3) lines[heavy] += 0.03;
    else length += 0.03;
  }
  const [left, right] = ends();
  return {
    weight: a.weight + b.weight,
    boxes: [
      ...place(0),
      ...place(1),
      { left: left.x, right: 0, top: 0, bottom: Math.max(left.y, 0.02) },
      { left: 0, right: right.x, top: 0, bottom: Math.max(right.y, 0.02) },
    ],
    draw(ctx, pen) {
      for (const [end, line, own] of [[left, lines[0], a], [right, lines[1], b]] as const) {
        drawThread(ctx, pen, end.x, end.y, end.y + line);
        ctx.save();
        ctx.translate(end.x, end.y + line);
        own.draw(ctx, pen);
        ctx.restore();
      }
      const wire = Math.max(0.0085, pen.pixel * 1.4);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const [color, width] of [[pen.halo, wire + 0.0115], [pen.wire, wire]] as const) {
        if (pen.flat !== null && color === pen.halo) continue;
        ctx.strokeStyle = pen.flat ?? color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(left.x, left.y);
        ctx.quadraticCurveTo(left.x * 0.5, eye * 1.6 + left.x * 0.5 * tilt, 0, eye * 2);
        ctx.quadraticCurveTo(right.x * 0.5, eye * 1.6 + right.x * 0.5 * tilt, right.x, right.y);
        ctx.stroke();
      }
      ctx.lineWidth = Math.max(0.0065, pen.pixel);
      ctx.beginPath();
      ctx.arc(0, eye, eye, 0, TAU);
      for (const end of [left, right]) {
        ctx.moveTo(end.x + 0.008, end.y + 0.003);
        ctx.arc(end.x, end.y + 0.003, 0.008, 0, TAU);
      }
      ctx.stroke();
    },
  };
}

// scheme-mode: semantic — bg gaps and cut-outs, the strongest foreground for wires, foreground colours for the shapes
export const balanceMobileShapes: PatternGenerator = {
  name: 'balance-mobile-shapes',
  displayName: 'Balance Mobile Shapes',
  description:
    'Hanging mobiles in perfect balance: thin curved arms carry leaves, discs, moons, fish and birds on fine threads, some turned to the side, with a soft shadow on the wall. Nursery, mid-century, calm.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const armSpan = getParam(options, paramDefs, 'armSpan');
    const tiers = getParam(options, paramDefs, 'tiers');
    const shapeMix = getParam(options, paramDefs, 'shapeMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const random = forkRand(rand);

    const frame = enterVisibleFrame(ctx, options);
    const unit = Math.min(frame.width, frame.height) / granularity;
    const [W, H] = [frame.width / unit, frame.height / unit];
    ctx.scale(unit, unit);

    let lastColor = '';
    const makeShape = (own: Rand, theme: Kind, size: number): Hanging => {
      const [other, kindRoll, colorRoll, side, facing, sway, style, detailRoll] = Array.from({ length: 8 }, own);
      const kind = other < shapeMix ? pick(KINDS, kindRoll) : theme;
      const color = pick(pool.length > 1 ? withoutColor(pool, lastColor) : pool, colorRoll);
      lastColor = color;
      const others = withoutColor(pool, color);
      return hangShape({
        kind,
        size: size * (kind === 'fish' || kind === 'bird' ? 0.82 : kind === 'leaf' ? 1.05 : 0.92),
        turn: (side < 0.5 ? -1 : 1) * (facing < 0.16 ? mix(0.12, 0.3, facing / 0.16) : mix(0.72, 1, facing)),
        sway: (sway - 0.5) * 0.3,
        style,
        color,
        detail: contrastingColor(color, detailRoll < 0.5 ? [bg, ...others] : [...others, bg], 1.8),
      });
    };

    const makeMobile = (own: Rand, theme: Kind, depth: number, scale: number): Hanging => {
      const [sizeRoll, spanRoll, yaw, tilt, lineA, lineB, swap, branch, pair] = Array.from({ length: 9 }, own);
      const size = scale * mix(0.05, 0.074, sizeRoll);
      if (depth === 0) return makeShape(own, theme, size);
      const rest = makeMobile(own, theme, depth - 1, scale);
      let other: Hanging;
      if (depth > 1 && branch < 0.55) other = makeMobile(own, theme, depth > 2 && pair < 0.4 ? 2 : 1, scale * 0.92);
      else {
        // A lone shape has to be heavy enough to hold up the rest of the mobile.
        const kindArea = 2;
        other = makeShape(own, theme, Math.min(scale * 0.125, Math.max(size * 1.15, Math.sqrt((rest.weight * 0.3) / kindArea))));
      }
      const span = armSpan * scale * mix(0.2, 0.3, spanRoll) * (0.8 + depth * 0.22) * Math.cos(yaw * 1.05);
      const lines: [number, number] = [scale * mix(0.02, 0.08, lineA), scale * mix(0.04, 0.13, lineB)];
      const angle = (tilt - 0.5) * 0.2;
      return swap < 0.5 ? hangArm(other, rest, span, lines, angle) : hangArm(rest, other, span, [lines[1], lines[0]], angle);
    };

    interface Placed {
      x: number;
      y: number;
      item: Hanging;
      boxes: Box[];
      around: Box;
    }
    const placed: Placed[] = [];
    const surround = (boxes: readonly Box[]): Box => ({
      left: Math.min(...boxes.map((b) => b.left)),
      right: Math.max(...boxes.map((b) => b.right)),
      top: Math.min(...boxes.map((b) => b.top)),
      bottom: Math.max(...boxes.map((b) => b.bottom)),
    });
    // With many mobiles in the picture the single shapes would only add threads.
    const crowd = Math.min(1, Math.max(0, granularity - 1) / 3);
    const rounds = [
      { share: 0.62, depth: tiers, scale: 1.3, gap: 0.05 },
      { share: 1.2, depth: Math.max(1, tiers - 1), scale: 0.86, gap: 0.045 },
      { share: mix(2.4, 1.6, crowd), depth: 1, scale: mix(0.74, 0.9, crowd), gap: 0.04 },
      { share: mix(7, 1.2, crowd), depth: 0, scale: 0.72, gap: 0.035 },
    ];
    rounds.forEach(({ share, depth, scale, gap }, round) => {
      const count = Math.max(1, Math.round(W * H * share));
      for (let i = 0; i < count; i++) {
        const own = forkRand(random);
        const theme = pick(THEMES, own());
        const whole = makeMobile(own, theme, depth, scale * mix(0.92, 1.08, own()));
        const full = surround(whole.boxes);
        // A tall or wide mobile gets smaller instead of leaving the picture.
        const item = shrinkTo(whole, Math.min(0.88 / full.bottom, Math.max(0.95, W * 0.9) / (full.right - full.left)));
        const size = surround(item.boxes);
        for (let attempt = 0; attempt < 40; attempt++) {
          const [px, py] = [own(), own()];
          const x = round === 0 && attempt < 12 && W < 2.4 ? mix(-size.left + 0.03, W - size.right - 0.03, px) : mix(-0.08, W + 0.08, px);
          const y = mix(0.05, Math.max(0.12, H - size.bottom * (round === 0 ? 1 : 0.8)), round === 0 && H < 1.6 ? py * 0.4 : py);
          const around = { left: size.left + x, right: size.right + x, top: size.top + y, bottom: size.bottom + y };
          if (placed.some((p) => Math.abs(p.x - x) < 0.028)) continue;
          const near = placed.filter((p) => collide([p.around], [around], gap));
          const boxes = moved(item.boxes, x, y);
          if (near.some((p) => collide(p.boxes, boxes, gap))) continue;
          placed.push({ x, y, item, boxes, around });
          break;
        }
      }
    });

    // Lower ones first: their threads pass behind whatever hangs above them.
    placed.sort((a, b) => b.y - a.y);
    const shadow = lerpColor(bg, ink, 0.11);
    const pens: Pen[] = [
      { flat: shadow, wire: shadow, thread: shadow, halo: shadow, pixel: 1 / unit },
      { flat: null, wire: ink, thread: lerpColor(bg, ink, mix(0.5, 0.3, crowd)), halo: bg, pixel: 1 / unit },
    ];
    for (const pen of pens) {
      ctx.save();
      if (pen.flat !== null) ctx.translate(0.045, 0.035);
      for (const { x, y, item } of placed) {
        if (pen.flat === null) drawThread(ctx, pen, x, -0.1, y);
        ctx.save();
        ctx.translate(x, y);
        item.draw(ctx, pen);
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
