import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lanternSize', label: 'Lantern Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.35, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'depth', label: 'Depth (near ones only to many layers)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Tones {
  night: string;
  light: string;
  dark: string;
  glow: number;
}

interface Paper {
  main: string;
  second: string;
  third: string;
}

// ── Forms ───────────────────────────────────────────────────────────────────

interface Form {
  /** Half the height, in lantern units. */
  tall: number;
  /** Half the width at t, from -1 at the top to 1 at the bottom. */
  wide: (t: number) => number;
  /** Hoops run around the paper, staves run from top to bottom. */
  ribs: 'hoops' | 'staves';
  count: number;
  cap: number;
}

const FORMS: readonly Form[] = [
  { tall: 0.88, wide: (t) => Math.sqrt(Math.max(0, 1 - t * t * 0.86)), ribs: 'hoops', count: 11, cap: 0.4 },
  { tall: 1.28, wide: (t) => 0.66 * Math.max(0, 1 - Math.abs(t) ** 5 * 0.55), ribs: 'hoops', count: 15, cap: 0.34 },
  { tall: 0.94, wide: (t) => Math.sqrt(Math.max(0, 1 - t * t * 0.93)), ribs: 'staves', count: 10, cap: 0.28 },
  {
    // A wide shoulder that runs down to a narrow foot.
    tall: 0.9,
    wide: (t) =>
      (0.2 + 0.86 * Math.max(0, Math.cos((t * 0.86 + 0.24) * 1.38)) ** 0.85) *
      (t < -0.55 ? Math.sqrt(1 - ((t + 0.55) / 0.465) ** 2) : 1),
    ribs: 'staves',
    count: 12,
    cap: 0.26,
  },
];

const STEPS = 28;

function traceForm(ctx: Ctx, form: Form) {
  ctx.beginPath();
  for (let i = 0; i <= STEPS; i++) {
    const t = (i / STEPS) * 2 - 1;
    ctx.lineTo(form.wide(t), t * form.tall);
  }
  for (let i = STEPS; i >= 0; i--) {
    const t = (i / STEPS) * 2 - 1;
    ctx.lineTo(-form.wide(t), t * form.tall);
  }
  ctx.closePath();
}

/** Seen from a little below, hoops above the middle bow up and those near the foot bow less. */
const sag = (t: number) => -0.13 + t * 0.05;

function traceHoop(ctx: Ctx, form: Form, t: number, backwards = false, begin = true) {
  const w = form.wide(t);
  const y = t * form.tall;
  const [from, to] = backwards ? [w, -w] : [-w, w];
  if (begin) ctx.moveTo(from, y);
  else ctx.lineTo(from, y);
  ctx.bezierCurveTo(from * 0.62, y + sag(t) * w * 1.33, to * 0.62, y + sag(t) * w * 1.33, to, y);
}

function traceStave(ctx: Ctx, form: Form, turn: number, backwards = false) {
  for (let i = 0; i <= STEPS; i++) {
    const t = ((backwards ? STEPS - i : i) / STEPS) * 2 - 1;
    const x = form.wide(t) * Math.sin(turn);
    if (i === 0 && !backwards) ctx.moveTo(x, t * form.tall);
    else ctx.lineTo(x, t * form.tall);
  }
}

/** Paper decoration, inside the clipped outline. */
function drawDecoration(ctx: Ctx, form: Form, paper: Paper, rand: Rand) {
  const kind = Math.floor(rand() * 4);
  const band = 0.34 + rand() * 0.2;
  if (form.ribs === 'staves') {
    // Every other strip of paper is stained in the second colour.
    for (let i = 0; i < form.count; i += 2) {
      const from = -Math.PI / 2 + (i / form.count) * Math.PI;
      const to = from + Math.PI / form.count;
      ctx.fillStyle = kind === 1 && i % 4 === 0 ? paper.third : paper.second;
      ctx.beginPath();
      traceStave(ctx, form, from);
      traceStave(ctx, form, to, true);
      ctx.closePath();
      ctx.fill();
    }
    return;
  }
  ctx.fillStyle = paper.second;
  for (const [from, to] of [[-1.2, -1 + band], [1 - band, 1.2]]) {
    ctx.beginPath();
    ctx.moveTo(-1.2, from * form.tall);
    ctx.lineTo(1.2, from * form.tall);
    const t = Math.abs(from) > 1 ? to : from;
    if (from < 0) {
      ctx.lineTo(1.2, t * form.tall);
      traceHoop(ctx, form, t, true, false);
      ctx.lineTo(-1.2, t * form.tall);
    } else {
      ctx.moveTo(-1.2, 1.2 * form.tall);
      ctx.lineTo(-1.2, t * form.tall);
      traceHoop(ctx, form, t, false, false);
      ctx.lineTo(1.2, t * form.tall);
      ctx.lineTo(1.2, 1.2 * form.tall);
    }
    ctx.closePath();
    ctx.fill();
  }
  const size = 0.42 * form.wide(0);
  const y = sag(0) * form.wide(0) * 0.9;
  ctx.fillStyle = paper.third;
  ctx.beginPath();
  if (kind === 0) {
    ctx.arc(0, y, size, 0, TAU);
  } else if (kind === 1) {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU - TAU / 4;
      ctx.moveTo(Math.cos(a) * size * 1.02, y + Math.sin(a) * size);
      ctx.arc(Math.cos(a) * size * 0.58, y + Math.sin(a) * size * 0.58, size * 0.46, 0, TAU);
    }
  } else if (kind === 2) {
    // A row of diamonds that turns away at both sides.
    for (let i = -2; i <= 2; i++) {
      const x = Math.sin(i * 0.62) * form.wide(0);
      const half = Math.cos(i * 0.62) * size * 0.56;
      const at = y * (1 - (i / 2.6) ** 2);
      ctx.moveTo(x, at - size * 0.8);
      ctx.lineTo(x + half, at);
      ctx.lineTo(x, at + size * 0.8);
      ctx.lineTo(x - half, at);
      ctx.closePath();
    }
  } else {
    for (let i = -1; i <= 1; i++) {
      const at = y + i * size * 0.62;
      ctx.moveTo(-1.1, at);
      for (let s = 0; s <= 24; s++) ctx.lineTo(-1.1 + (s / 24) * 2.2, at + Math.sin(s * 0.9 + i) * size * 0.16 - size * 0.12);
      for (let s = 24; s >= 0; s--) ctx.lineTo(-1.1 + (s / 24) * 2.2, at + Math.sin(s * 0.9 + i) * size * 0.16 + size * 0.12);
      ctx.closePath();
    }
  }
  ctx.fill();
}

function drawTassel(ctx: Ctx, y: number, color: string, shade: string, px: number, sway: number) {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.03, 0.9 / px);
  ctx.beginPath();
  ctx.moveTo(0, y);
  ctx.lineTo(0, y + 0.16);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, y + 0.18, 0.07, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.045, y + 0.22);
  ctx.quadraticCurveTo(-0.07 + sway * 0.4, y + 0.42, -0.1 + sway, y + 0.7);
  ctx.quadraticCurveTo(sway, y + 0.74, 0.1 + sway, y + 0.7);
  ctx.quadraticCurveTo(0.07 + sway * 0.4, y + 0.42, 0.045, y + 0.22);
  ctx.closePath();
  ctx.fill();
  if (px < 26) return;
  ctx.strokeStyle = shade;
  ctx.lineWidth = Math.max(0.012, 0.6 / px);
  ctx.beginPath();
  for (const x of [-0.45, 0, 0.45]) {
    ctx.moveTo(x * 0.06 + sway * 0.1, y + 0.32);
    ctx.quadraticCurveTo(x * 0.1 + sway * 0.4, y + 0.5, x * 0.14 + sway, y + 0.69);
  }
  ctx.stroke();
}

function drawRound(ctx: Ctx, form: Form, paper: Paper, tones: Tones, rand: Rand, px: number) {
  traceForm(ctx, form);
  ctx.fillStyle = paper.main;
  ctx.fill();
  ctx.save();
  ctx.clip();
  drawDecoration(ctx, form, paper, rand);

  // Stains where the colour soaked into the paper.
  for (let i = 0; i < 3; i++) {
    const [x, y, r] = [(rand() - 0.5) * 1.5, (rand() - 0.5) * 1.6 * form.tall, 0.3 + rand() * 0.45];
    const stain = ctx.createRadialGradient(x, y, r * 0.2, x, y, r);
    stain.addColorStop(0, withAlpha(paper.third, 0.05));
    stain.addColorStop(0.86, withAlpha(paper.third, 0.24));
    stain.addColorStop(1, withAlpha(paper.third, 0));
    ctx.fillStyle = stain;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  const edge = ctx.createRadialGradient(0, 0.1, 0.45, 0, 0, Math.max(1, form.tall) * 1.08);
  edge.addColorStop(0, withAlpha(tones.dark, 0));
  edge.addColorStop(1, withAlpha(tones.dark, 0.5));
  ctx.fillStyle = edge;
  ctx.fillRect(-1.2, -1.5, 2.4, 3);
  drawFlame(ctx, 0.12, 0.95, tones);

  if (px > 9) {
    const wire = withAlpha(tones.dark, 0.55);
    ctx.strokeStyle = wire;
    ctx.lineWidth = Math.max(0.018, 0.75 / px);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    const count = px < 22 ? Math.ceil(form.count / 2) : form.count;
    for (let i = 1; i < count; i++) {
      if (form.ribs === 'hoops') traceHoop(ctx, form, (i / count) * 2 - 1);
      else traceStave(ctx, form, -Math.PI / 2 + (i / count) * Math.PI);
    }
    ctx.stroke();
    if (px > 30) {
      // The paper bulges between the ribs, so its upper half catches light.
      ctx.strokeStyle = withAlpha(tones.light, 0.3);
      ctx.save();
      if (form.ribs === 'hoops') ctx.translate(0, 0.03);
      else ctx.translate(0.022, 0);
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();

  const metal = lerpColor(tones.dark, paper.second, 0.35);
  const trim = lerpColor(paper.second, tones.light, 0.25);
  for (const end of [-1, 1]) {
    const y = end * form.tall;
    const w = form.cap;
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.moveTo(-w, y - end * 0.06);
    ctx.quadraticCurveTo(0, y - end * 0.06 - 0.07, w, y - end * 0.06);
    ctx.lineTo(w * 0.94, y + end * 0.08);
    ctx.quadraticCurveTo(0, y + end * 0.08 - 0.05, -w * 0.94, y + end * 0.08);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = trim;
    ctx.lineWidth = Math.max(0.025, 0.7 / px);
    ctx.beginPath();
    ctx.moveTo(-w, y - end * 0.06);
    ctx.quadraticCurveTo(0, y - end * 0.06 - 0.07, w, y - end * 0.06);
    ctx.stroke();
  }
}

/** The bright heart of a lantern. */
function drawFlame(ctx: Ctx, y: number, reach: number, tones: Tones) {
  const light = ctx.createRadialGradient(0, y, 0, 0, y, reach);
  light.addColorStop(0, withAlpha(tones.light, 0.45 + 0.5 * tones.glow));
  light.addColorStop(0.32, withAlpha(tones.light, 0.2 + 0.4 * tones.glow));
  light.addColorStop(1, withAlpha(tones.light, 0));
  ctx.fillStyle = light;
  ctx.fillRect(-1.3, y - 1.4, 2.6, 2.8);
}

/** A folded paper star: every ray has a lit and a shaded side, with small holes punched along the fold. */
function drawStar(ctx: Ctx, paper: Paper, tones: Tones, rand: Rand, px: number) {
  const rays = rand() < 0.5 ? 5 : rand() < 0.6 ? 6 : 8;
  const inner = rays === 5 ? 0.46 : rays === 6 ? 0.5 : 0.56;
  const outer = 1.14;
  const corner = (i: number, r: number): [number, number] => {
    const a = (i / (rays * 2)) * TAU - TAU / 4;
    return [Math.cos(a) * r, Math.sin(a) * r];
  };
  ctx.lineJoin = 'round';
  const half = (i: number, side: number) => {
    ctx.moveTo(0, 0);
    ctx.lineTo(...corner(i * 2, outer));
    ctx.lineTo(...corner(i * 2 + side, inner));
    ctx.closePath();
  };
  for (let i = 0; i < rays; i++) {
    const color = i % 2 === 0 || rays === 5 ? paper.main : paper.second;
    for (const side of [-1, 1]) {
      ctx.fillStyle = side < 0 ? lerpColor(color, tones.light, 0.16) : lerpColor(color, tones.dark, 0.34);
      ctx.beginPath();
      half(i, side);
      ctx.fill();
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 0.6 / px;
      ctx.stroke();
    }
  }
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < rays * 2; i++) ctx.lineTo(...corner(i, i % 2 === 0 ? outer : inner));
  ctx.closePath();
  ctx.clip();
  drawFlame(ctx, 0, 1.0, tones);
  ctx.restore();
  if (px > 12) {
    ctx.fillStyle = withAlpha(tones.light, 0.85);
    ctx.beginPath();
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * TAU - TAU / 4;
      for (const [d, r] of [[0.52, 0.05], [0.7, 0.036], [0.85, 0.024]]) {
        for (const side of px > 26 ? [-1, 1] : [1]) {
          const [x, y] = [Math.cos(a + (side * 0.075) / d) * d, Math.sin(a + (side * 0.075) / d) * d];
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      }
    }
    ctx.fill();
  }
  ctx.strokeStyle = withAlpha(tones.dark, 0.55);
  ctx.lineWidth = Math.max(0.02, 0.8 / px);
  ctx.beginPath();
  for (let i = 0; i < rays * 2; i++) ctx.lineTo(...corner(i, i % 2 === 0 ? outer : inner));
  ctx.closePath();
  ctx.stroke();
}

// ── Layers ──────────────────────────────────────────────────────────────────

/** Far, middle and near: size against the near ones, how much night lies in front, share of places used. */
const LAYERS = [
  { scale: 0.3, haze: 0.6, fill: 0.65 },
  { scale: 0.55, haze: 0.28, fill: 0.8 },
  { scale: 1, haze: 0, fill: 1 },
] as const;

// scheme-mode: semantic — bg or a dusk tint of the darkest colour behind, foregrounds as lit paper
export const stainedPaperLanterns: PatternGenerator = {
  name: 'stained-paper-lanterns',
  displayName: 'Stained Paper Lanterns',
  description:
    'Round, long, onion and star-shaped paper lanterns hang at different depths and glow from inside, with bent ribs, stained paper, tassels and warm halos at dusk. Festival, night market, light, summer.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lanternSize = getParam(options, paramDefs, 'lanternSize');
    const glow = getParam(options, paramDefs, 'glow');
    const depth = getParam(options, paramDefs, 'depth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const dark = lerpColor(byLight[byLight.length - 1], '#000000', 0.25);
    const night = contrastRatio(bg, '#000000') < 3 ? bg : lerpColor(byLight[byLight.length - 1], '#000000', 0.18);
    const light = lighten(byLight[0], 0.55);
    const lit = [...fgColors, bg].filter((color) => contrastRatio(color, night) >= 1.9);
    const pool = lit.length > 0 ? lit : [light];
    // Halos of one colour add up to a fog, so a small palette gets weaker ones.
    const mist = Math.min(1, 0.45 + 0.14 * pool.length);
    const tones: Tones = { night, light, dark, glow };

    ctx.fillStyle = night;
    ctx.fillRect(0, 0, options.width, options.height);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const scene = place(0);
    const dusk = ctx.createLinearGradient(0, 0, 0, height);
    const horizon = pool[Math.floor(scene() * pool.length)];
    dusk.addColorStop(0, night);
    dusk.addColorStop(1, lerpColor(night, horizon, 0.2));
    ctx.fillStyle = dusk;
    ctx.fillRect(-width, -height, width * 3, height * 3);

    LAYERS.forEach(({ scale, haze, fill }, layer) => {
      const near = layer === LAYERS.length - 1;
      const size = 0.185 * unit * lanternSize * (near ? 1 : scale * (1.25 - 0.25 * depth));
      const veil = haze * (0.45 + 0.55 * depth);
      const share = near ? fill : fill * Math.min(1, 0.25 + depth);
      const pitch = size * (near ? 2.75 : layer === 1 ? 3.6 : 4.4);
      const drop = size * (near ? 4.1 : 4.6);
      const cols = Math.ceil(width / 2 / pitch) + 1;
      const shift = scene();
      const haloed: (() => void)[] = [];
      const drawn: (() => void)[] = [];
      for (let col = -cols; col <= cols; col++) {
        const strand = place(1, layer, col);
        const x = width / 2 + (col + shift - 0.5 + (strand() - 0.5) * 0.42) * pitch;
        const used = strand() < share;
        // Neighbouring strands start at clearly different heights.
        let y = (0.16 + ((col & 1) === 0 ? 0.08 : 0.5) + strand() * 0.34) * drop;
        const lanterns: { y: number; rand: Rand }[] = [];
        for (let step = 0; y < height + size * 1.6; step++) {
          const random = place(2, layer, col, step);
          lanterns.push({ y, rand: random });
          y += drop * (0.92 + random() * 0.4);
        }
        if (!used || x < -size * 2.6 || x > width + size * 2.6 || lanterns.length === 0) continue;
        const end = lanterns[lanterns.length - 1].y;
        const cord = lerpColor(lerpColor(light, night, 0.45), night, veil);
        drawn.push(() => {
          ctx.strokeStyle = cord;
          ctx.lineWidth = Math.max(0.8, size * 0.022);
          ctx.beginPath();
          ctx.moveTo(x, -2);
          ctx.lineTo(x, end);
          ctx.stroke();
        });
        for (const { y: at, rand: random } of lanterns) {
          const first = Math.floor(random() * pool.length);
          const main = pool[first];
          const veiled = (color: string) => lerpColor(color, night, veil);
          const second = contrastingColor(main, [pool[(first + 1) % pool.length], pool[(first + 2) % pool.length], dark], 1.25);
          const third = contrastingColor(main, [pool[(first + 3) % pool.length], pool[(first + 1) % pool.length], dark], 1.25);
          const paper: Paper = { main: veiled(main), second: veiled(second), third: veiled(third) };
          const local: Tones = { ...tones, light: lerpColor(lerpColor(lighten(main, 0.72), light, 0.35), night, veil * 0.35), dark: veiled(dark), glow: glow * (1 - veil * 0.45) };
          const kind = random();
          const tilt = (random() - 0.5) * 0.12;
          const r = size * (0.9 + random() * 0.2);
          haloed.push(() => {
            const reach = r * (2.1 + glow * 0.9);
            const halo = ctx.createRadialGradient(x, at, r * 0.5, x, at, reach);
            const strength = mist * (0.18 + 0.45 * glow) * (1 - veil);
            halo.addColorStop(0, withAlpha(main, strength));
            halo.addColorStop(0.3, withAlpha(main, strength * 0.5));
            halo.addColorStop(0.6, withAlpha(main, strength * 0.16));
            halo.addColorStop(1, withAlpha(main, 0));
            ctx.fillStyle = halo;
            ctx.fillRect(x - reach, at - reach, reach * 2, reach * 2);
          });
          drawn.push(() => {
            ctx.save();
            ctx.translate(x, at);
            ctx.rotate(tilt);
            ctx.scale(r, r);
            const tassel = lerpColor(paper.second, local.light, 0.15);
            const form = FORMS[Math.min(FORMS.length - 1, Math.floor((kind / 0.76) * FORMS.length))];
            if (kind >= 0.76) {
              drawTassel(ctx, 0.5, tassel, local.dark, r, -tilt * 0.8);
              drawStar(ctx, paper, local, random, r);
            } else {
              drawTassel(ctx, form.tall + 0.03, tassel, local.dark, r, -tilt * 0.8);
              drawRound(ctx, form, paper, local, random, r);
            }
            ctx.restore();
          });
        }
      }
      for (const draw of haloed) draw();
      for (const draw of drawn) draw();
    });

    // Fireflies, the smallest lights.
    const count = Math.min(400, Math.round((width * height) / (unit * unit) * 14));
    for (let i = 0; i < count; i++) {
      const random = place(3, i);
      const [x, y, r] = [random() * width, random() * height, (0.0022 + random() * 0.004) * unit];
      const color = pool[Math.floor(random() * pool.length)];
      if (r < 0.7) continue;
      ctx.fillStyle = withAlpha(lerpColor(color, light, 0.4), 0.18);
      ctx.beginPath();
      ctx.arc(x, y, r * 3, 0, TAU);
      ctx.fill();
      ctx.fillStyle = lerpColor(color, light, 0.5);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  },
};
