import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'animals', label: 'Animals (a few to a full chorus)', min: 0.5, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'loudness', label: 'Loudness', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Path text with absolute numbers: M, L, Q, C and Z as in SVG, E x y rx ry [turn]
 * for an ellipse, R x y w h [r] for a box, and O or W for a closed or an open
 * curve through the listed points.
 */
function trace(ctx: Ctx, text: string) {
  for (const [, name, rest] of text.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else if (name === 'E') {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    } else {
      const count = n.length / 2;
      const closed = name === 'O';
      const at = (i: number) => (closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i))) * 2;
      ctx.moveTo(n[0], n[1]);
      for (let i = 0; i < (closed ? count : count - 1); i++) {
        const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        ctx.bezierCurveTo(
          n[b] + (n[c] - n[a]) / 6, n[b + 1] + (n[c + 1] - n[a + 1]) / 6,
          n[c] - (n[d] - n[b]) / 6, n[c + 1] - (n[d + 1] - n[b + 1]) / 6,
          n[c], n[c + 1],
        );
      }
      if (closed) ctx.closePath();
    }
  }
}

/** Draws in a motif's own units: about 100 from its centre to its edge. */
class Pen {
  /** Leave out what would be smaller than a pixel or two */
  readonly plain: boolean;
  private readonly thin: number;

  constructor(readonly ctx: Ctx, pixels: number, readonly gap: string) {
    this.plain = pixels < 0.62;
    this.thin = 1 / pixels;
  }
  fill(color: string, path: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(width, this.thin);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.stroke();
  }
  /** A shape with a thin line in the colour behind it, so it stands apart from its neighbours */
  cut(color: string, path: string, width = 3) {
    this.line(this.gap, width, path);
    this.fill(color, path);
  }
  /** A round-ended line with the same kind of gap */
  limb(color: string, width: number, path: string) {
    this.line(this.gap, width + 3, path);
    this.line(color, width, path);
  }
  inside(path: string, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
  at(x: number, y: number, scale: number, turn: number, draw: () => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(scale, scale);
    draw();
    this.ctx.restore();
  }
}

// ── Singers. They stand on y = 52, face right and are about 110 tall. ───────

interface Coat {
  /** Main coat */
  a: string;
  /** Second colour */
  b: string;
  /** Beaks, combs and flowers */
  c: string;
  pale: string;
  ink: string;
  leaf: string;
  /** Inside of an open mouth, and the tongue */
  mouth: string;
  tongue: string;
}
interface Singer {
  mouth: [number, number];
  scale: number;
  voice: Voice;
  draw: (pen: Pen, coat: Coat) => void;
}

const wolf: Singer = {
  mouth: [27, -70],
  scale: 0.98,
  voice: howl,
  draw: (pen, { a, pale, ink, mouth, tongue }) => {
    pen.cut(a, 'O-26 44 -46 48 -66 36 -70 14 -62 8 -56 24 -40 30 -24 28');
    pen.fill(pale, 'O-70 14 -62 8 -58 20 -64 26');
    pen.cut(mouth, 'M8 -56L25 -77L33 -62L14 -44Z', 2);
    pen.fill(tongue, 'M12 -52Q20 -62 29 -66L31 -61L16 -46Z');
    const body = 'M-30 52C-46 38 -44 12 -30 -6C-20 -18 -18 -28 -16 -38L-31 -45L-10 -53C-4 -62 8 -73 19 -83C23 -87 31 -84 30 -78L12 -55C10 -51 12 -50 15 -51L31 -64C36 -65 37 -60 34 -57L18 -40C15 -34 20 -28 19 -22L27 -19L20 -12L28 -7L21 0L27 6C24 20 21 32 22 45L33 48Q36 54 31 54L10 54L9 26C2 32 1 42 6 48L13 50Q15 54 11 54L-20 54Q-27 55 -30 52Z';
    pen.cut(a, body);
    pen.inside(body, () => {
      pen.fill(pale, 'M10 -52C2 -46 0 -36 6 -26C-2 -14 4 0 12 10L12 60L40 60L40 -60L14 -50Z');
      pen.fill(a, 'M6 -26L12 -24L8 -16L15 -12L10 -4L18 2L14 12L22 18L20 60L8 60L4 0Z');
    });
    pen.fill(ink, 'O22 -86 30 -86 32 -79 26 -77');
    pen.line(contrastingColor(a, [ink, pale]), 2.2, 'M-3 -60Q3 -58 5 -64');
    pen.line(contrastingColor(a, [ink, pale]), 2, 'M-22 24C-14 12 2 16 4 30M-24 -44L-14 -46M14 50L14 53M20 50L20 53');
  },
};

const cow: Singer = {
  mouth: [80, -59],
  scale: 0.86,
  voice: moo,
  draw: (pen, { a, b, c, pale, ink, mouth, tongue }) => {
    const far = lerpColor(pale, ink, 0.3);
    pen.limb(far, 3.4, 'M-56 -12C-74 -4 -66 14 -72 24');
    pen.fill(ink, 'O-72 20 -66 32 -72 42 -78 32');
    pen.cut(far, 'M-34 14L-36 52L-25 52L-22 20ZM16 14L18 52L29 52L30 14Z', 2.4);
    pen.cut(lerpColor(pale, tongue, 0.5), 'O-34 18 -18 20 -16 30 -24 32 -24 37 -29 37 -30 33 -36 28', 2.4);
    const body = 'M-58 -10C-54 -24 -30 -22 -6 -20C10 -20 22 -28 32 -44C38 -54 56 -50 58 -38C54 -20 54 -4 44 10L44 52L32 52L30 24C10 28 -20 28 -40 22L-42 52L-54 52C-56 34 -62 10 -58 -10Z';
    pen.cut(pale, body);
    pen.inside(body, () => {
      pen.fill(a, 'O-66 -20 -46 -28 -32 -14 -38 6 -58 8M0 0O-10 -24 14 -26 18 -8 4 4 -12 -4M0 0O24 6 44 -4 56 12 40 24M0 0O-30 14 -14 10 -8 24 -24 32');
      pen.fill(ink, 'R-60 46 90 8M0 0R28 46 30 8');
    });
    pen.cut(mouth, 'M64 -58L88 -70L86 -50Z', 2);
    pen.fill(tongue, 'M68 -55Q78 -62 86 -58L85 -51Z');
    pen.cut(c, 'M44 -66C38 -72 38 -80 44 -86C46 -78 50 -74 54 -70Z', 2.2);
    pen.cut(a, 'O40 -60 26 -72 14 -68 18 -58 32 -52', 2.4);
    const head = 'M34 -46C32 -60 44 -70 58 -71L82 -78C91 -80 95 -71 90 -66L70 -58C67 -56 68 -53 71 -53L84 -52C90 -50 88 -40 80 -40L56 -36C46 -34 36 -36 34 -46Z';
    pen.cut(pale, head);
    pen.inside(head, () => {
      pen.fill(a, 'O30 -76 56 -78 58 -62 44 -48 30 -44');
      pen.fill(b, 'O74 -84 100 -86 98 -60 80 -62M0 0O76 -54 98 -56 94 -34 78 -38');
    });
    pen.fill(ink, 'E86 -72 1.8 2.4');
    pen.line(contrastingColor(a, [ink, pale]), 2.4, 'M48 -60Q52 -56 56 -62');
    pen.line(c, 4, 'M36 -30Q44 -22 56 -24');
    pen.cut(c, 'M42 -22L52 -20L55 -8L38 -10Z', 2);
    pen.fill(ink, 'E46 -8 2.4 2.4');
  },
};

const cat: Singer = {
  mouth: [30, -33],
  scale: 0.98,
  voice: yowl,
  draw: (pen, { a, c, pale, ink, mouth, tongue }) => {
    const mark = contrastingColor(a, [ink, pale]);
    pen.limb(a, 10, 'M-20 45C-50 50 -62 26 -52 8C-47 0 -38 5 -43 12');
    const body = 'M-28 52C-42 34 -34 8 -16 -8L16 -14C21 0 19 10 20 24L22 46L32 48Q36 54 30 54L8 54L6 32C-1 38 -3 46 4 48L10 50Q12 54 8 54L-20 54Q-27 55 -28 52Z';
    pen.cut(a, body);
    pen.inside(body, () => {
      pen.fill(pale, 'M4 -20C6 -4 6 8 12 22L30 20L30 -20Z');
      pen.line(mark, 4.4, 'M-40 14L-20 16M-42 26L-22 26M-42 38L-24 37M-30 2L-14 6');
    });
    pen.line(mark, 2, 'M-20 26C-12 16 0 20 0 32');
    pen.at(4, -31, 1.06, -0.45, () => {
      pen.cut(mouth, 'M4 6L20 2L22 18L6 16Z', 2);
      pen.fill(tongue, 'M8 13Q14 8 20 11L21 17Q14 19 8 17Z');
      const head = 'M-22 4C-25 -6 -24 -12 -22 -16L-25 -37L-8 -25Q2 -27 10 -22L22 -34L21 -11C27 -8 31 -5 30 -1C29 3 24 3 18 4L7 9L22 16C25 21 19 25 12 24C0 27 -17 22 -22 4Z';
      pen.cut(a, head);
      pen.inside(head, () => pen.fill(pale, 'O14 -8 30 -10 34 4 16 6M0 0O2 14 24 14 28 26 6 28'));
      pen.fill(tongue, 'M-21 -30L-19 -20L-12 -24ZM19 -28L18 -19L13 -21Z');
      pen.fill(pale, 'M19 3L17 9L14.6 4.6Z');
      pen.line(mark, 2.6, 'M4 -14L13 -10L4 -6');
      pen.fill(c, 'E28 -4 3.4 3');
      pen.line(mark, 3, 'M-6 -24L-7 -16M0 -25L0 -18');
      pen.line(mark, 1.3, 'M14 0L-4 3M14 2L-2 9');
    });
    pen.cut(c, 'O-14 -13 0 -7 17 -15 19 -9 2 0 -14 -6', 1.6);
    pen.cut(pale, 'E6 0 4.4 4.4', 1.6);
  },
};

const rooster: Singer = {
  mouth: [44, -63],
  scale: 0.94,
  voice: crow,
  draw: (pen, { a, b, c, pale, ink, leaf, mouth }) => {
    const plumes = [leaf, a, c, b, leaf];
    const paths = [
      'M-22 14C-38 26 -62 26 -74 8C-60 12 -48 2 -26 -4Z',
      'M-26 10C-46 12 -70 -2 -74 -24C-60 -12 -44 -12 -22 -6Z',
      'M-26 6C-46 0 -66 -22 -60 -46C-50 -30 -36 -22 -16 -8Z',
      'M-22 4C-38 -10 -50 -38 -36 -58C-32 -40 -22 -26 -8 -12Z',
      'M-18 4C-26 -16 -28 -38 -14 -54C-14 -38 -8 -26 2 -14Z',
    ];
    paths.forEach((path, i) => pen.cut(plumes[i], path, 2.4));
    pen.line(c, 4, 'M-6 26L-6 48M-6 49L-17 52M-6 49L5 53M8 24L10 48M10 49L0 53M10 49L21 52');
    const body = 'M30 -54C32 -38 42 -22 38 -2C32 22 8 32 -12 24C-30 16 -36 2 -32 -10C-18 0 -4 -8 2 -22C8 -36 10 -48 16 -58C20 -66 30 -62 30 -54Z';
    pen.cut(a, body);
    pen.inside(body, () => {
      pen.fill(pale, 'M0 -90L50 -90L50 -20L42 -26L37 -15L30 -25L24 -13L17 -24L11 -13L4 -26L-8 -20Z');
    });
    pen.cut(b, 'M-22 -2C-8 -8 12 -8 20 2C14 16 0 20 -14 14L-6 10L-20 8L-11 4Z', 2.4);
    pen.cut(mouth, 'M30 -60L46 -70L45 -58L31 -52Z', 1);
    pen.cut(c, 'M28 -64C36 -72 44 -76 53 -76C48 -68 42 -62 32 -58ZM31 -55C38 -56 44 -56 50 -53C44 -48 36 -46 30 -48Z', 2);
    pen.cut(b, 'O29 -48 37 -40 34 -30 27 -32 26 -42', 2);
    pen.cut(b, 'M10 -56C0 -66 6 -74 12 -68C10 -80 20 -82 22 -72C26 -82 36 -78 31 -66C28 -60 20 -62 10 -56Z', 2);
    pen.line(ink, 2.2, 'M19 -56Q22 -60 25 -56');
  },
};

const goose: Singer = {
  mouth: [52, -62],
  scale: 0.92,
  voice: honk,
  draw: (pen, { a, b, c, pale, ink, mouth }) => {
    pen.line(c, 4, 'M-8 26L-6 49M14 24L18 49');
    pen.cut(c, 'M-10 46L8 52L-14 54ZM14 46L32 52L10 54Z', 1.4);
    const body = 'M-66 -8C-52 -6 -30 -14 -8 -12C6 -12 14 -22 13 -38C12 -56 14 -72 28 -73C40 -74 45 -64 41 -56C36 -46 33 -42 33 -30C34 -16 40 -8 34 8C27 28 2 34 -20 28C-42 22 -56 8 -66 -8Z';
    pen.cut(pale, body);
    pen.inside(body, () => {
      pen.fill(a, 'R-80 -90 140 58');
      pen.fill(b, 'M0 -34L50 -34L50 -28L0 -28Z');
    });
    pen.cut(a, 'M-46 2C-26 -8 0 -10 16 0C10 16 -8 22 -26 18L-16 13L-36 12L-24 7Z', 2.4);
    if (!pen.plain) pen.line(pale, 1.8, 'M-14 3Q-2 0 8 3M-10 9Q0 6 8 9');
    pen.cut(mouth, 'M38 -66L56 -72L56 -56L38 -54Z', 1);
    pen.cut(c, 'M36 -71C46 -74 56 -78 66 -76C62 -68 52 -64 40 -62ZM40 -58C48 -60 56 -58 62 -53C54 -48 44 -48 37 -51Z', 2);
    pen.line(contrastingColor(a, [pale, ink]), 2.4, 'M27 -64Q30 -68 33 -64');
  },
};

const frog: Singer = {
  mouth: [27, -8],
  scale: 1,
  voice: croak,
  draw: (pen, { a, b, c, pale, ink, leaf, mouth, tongue }) => {
    pen.cut(lerpColor(leaf, ink, 0.18), 'M8 44L74 38C80 56 20 64 -20 61C-60 60 -80 50 -66 40C-46 28 34 26 60 32Z', 2.4);
    pen.cut(b, 'M-56 38C-68 34 -70 24 -64 20C-60 24 -58 24 -56 14C-50 20 -50 24 -46 20C-42 28 -44 36 -56 38Z', 2);
    pen.fill(c, 'E-56 30 3.4 2.6');
    for (const s of [-1, 1]) {
      pen.cut(a, `O${s * 26} 44 ${s * 50} 44 ${s * 54} 22 ${s * 38} 10 ${s * 24} 20`, 2.6);
      pen.cut(a, `M${s * 24} 40L${s * 58} 42L${s * 54} 47L${s * 60} 50L${s * 50} 50L${s * 50} 54L${s * 40} 49L${s * 24} 49Z`, 2);
    }
    pen.cut(a, 'O-30 40 -36 14 -34 -8 -18 -18 0 -20 18 -18 34 -8 36 14 30 40 0 48', 3);
    pen.cut(a, 'E-17 -22 12.5 12.5M0 0E17 -22 12.5 12.5', 2.6);
    pen.fill(pale, 'E-17 -23 8.4 8.4E17 -23 8.4 8.4');
    pen.fill(ink, 'R-24 -25 14 4 2R10 -25 14 4 2');
    pen.cut(pale, 'E0 22 27 22', 2.4);
    pen.line(lerpColor(pale, a, 0.5), 2.4, 'M-16 30Q-8 40 6 39M-20 20Q-20 26 -18 29');
    pen.fill(mouth, 'M-26 -6Q0 -14 26 -6Q18 8 0 8Q-18 8 -26 -6Z');
    pen.fill(tongue, 'E0 3 13 4');
    pen.line(ink, 2.4, 'M-29 -7Q-27 -4 -25 -6M29 -7Q27 -4 25 -6');
    pen.fill(lerpColor(a, ink, 0.28), 'E-29 6 3.4 3.4E30 2 4 4E-26 16 2.2 2.2E44 24 3.6 3.6E-46 26 4 4E33 12 2.4 2.4');
    pen.limb(a, 7, 'M-20 36L-22 52L-30 54M20 36L22 52L30 54');
  },
};

const songbird: Singer = {
  mouth: [46, -47],
  scale: 0.98,
  voice: trill,
  draw: (pen, { a, b, c, pale, ink, leaf, mouth }) => {
    pen.limb(lerpColor(ink, pale, 0.25), 6, 'M-72 46C-30 36 10 44 72 30');
    pen.cut(leaf, 'M50 34C52 18 66 12 76 14C76 26 66 36 50 34ZM-46 40C-60 36 -66 26 -64 18C-52 20 -44 28 -46 40ZM30 40C34 54 46 58 56 56C54 46 44 38 30 40Z', 2.2);
    pen.cut(b, 'M-30 8L-68 26L-60 36L-22 22Z', 2.4);
    pen.line(ink, 3, 'M-2 22L-4 38M12 20L12 37');
    const body = 'M38 -38C38 -58 8 -62 0 -40C-6 -22 -26 -10 -40 10C-28 26 4 30 22 14C38 0 40 -18 38 -38Z';
    pen.cut(a, body);
    pen.inside(body, () => {
      pen.fill(pale, 'O44 -34 26 -26 14 -6 2 26 30 34 50 0');
      pen.fill(c, 'O44 -34 26 -28 18 -12 28 0 48 -6');
    });
    pen.cut(b, 'M-36 10C-26 -10 -8 -22 10 -16C14 0 2 14 -14 16L-10 10L-26 14L-20 6Z', 2.4);
    pen.cut(mouth, 'M36 -45L47 -51L46 -42L36 -38Z', 1);
    pen.cut(c, 'M34 -50L54 -60L38 -42ZM37 -41L52 -40L35 -33Z', 2);
    pen.fill(ink, 'E22 -44 3.6 3.6');
    pen.fill(pale, 'E23 -45.4 1.2 1.2');
  },
};

const cricket: Singer = {
  mouth: [52, 14],
  scale: 0.96,
  voice: chirr,
  draw: (pen, { a, b, c, pale, ink, leaf, mouth }) => {
    pen.cut(leaf, 'M-82 58C-40 34 20 30 84 44C30 42 -30 50 -78 66Z', 2.4);
    pen.line(ink, 2.2, 'M44 -4C50 -34 26 -56 -14 -56M38 -4C36 -28 10 -40 -30 -36');
    pen.limb(lerpColor(b, ink, 0.3), 4, 'M14 24L20 38L14 44M30 22L38 36L46 40');
    pen.limb(b, 3.4, 'M-30 -22L-48 34L-60 40');
    pen.cut(a, 'O-62 20 -34 4 4 -2 30 2 34 18 14 28 -26 30', 2.8);
    pen.line(contrastingColor(a, [ink, pale]), 2.2, 'M-44 16Q-46 22 -42 27M-30 10Q-32 20 -28 28M-14 6Q-16 18 -12 28');
    pen.cut(lerpColor(a, pale, 0.45), 'M22 0C0 -14 -40 -8 -64 10C-44 14 -8 16 18 12Z', 2.4);
    if (!pen.plain) pen.line(a, 1.8, 'M16 4C-4 -4 -34 0 -52 8M8 9C-8 4 -26 6 -38 10M0 -6L-6 10M-20 -7L-24 10');
    pen.cut(b, 'M4 18C-4 6 -20 -16 -34 -24C-34 -14 -22 10 -8 22Z', 2.4);
    pen.cut(a, 'O28 6 34 -8 48 -10 58 0 58 14 48 24 34 22', 2.8);
    pen.fill(mouth, 'M58 8L49 10Q48 18 55 18Z');
    pen.fill(pale, 'E46 -1 6.4 7.4');
    pen.fill(ink, 'E48 0 3.4 4.2');
    pen.fill(c, 'E38 11 3.4 2.4');
  },
};

// ── Voices. Each has its own outline and its own filling. ───────────────────

interface Call {
  pen: Pen;
  /** Balloon centre and half size */
  x: number;
  y: number;
  rx: number;
  ry: number;
  mouth: Point;
  loud: number;
  fill: string;
  /** Pattern colours on the filling */
  a: string;
  b: string;
  flip: number;
  random: Rand;
}
interface Balloon {
  outline: () => void;
  filling: () => void;
  sharp?: boolean;
}
type Voice = (call: Call) => Balloon;

/** Closed outline through `points`, opened towards the mouth and drawn out to it. */
function tracePointed(ctx: Ctx, { x, y, mouth }: Call, points: Point[], style: 'smooth' | 'straight' | 'bumps', opening = 0.24) {
  const toMouth = Math.atan2(mouth.y - y, mouth.x - x);
  const turn = (p: Point) => ((Math.atan2(p.y - y, p.x - x) - toMouth) % TAU + TAU) % TAU;
  const ring = points.filter((p) => turn(p) > opening && turn(p) < TAU - opening).sort((p, q) => turn(p) - turn(q));
  const last = ring.length - 1;
  ctx.moveTo(mouth.x, mouth.y);
  const bend = (p: Point) => ({ x: mix(mouth.x, p.x, 0.62) - (p.y - mouth.y) * 0.12, y: mix(mouth.y, p.y, 0.62) + (p.x - mouth.x) * 0.12 });
  const first = bend(ring[0]);
  ctx.quadraticCurveTo(first.x, first.y, ring[0].x, ring[0].y);
  for (let i = 0; i < last; i++) {
    const [p, q] = [ring[i], ring[i + 1]];
    if (style === 'straight') ctx.lineTo(q.x, q.y);
    else if (style === 'bumps') {
      const [mx, my, long] = [(p.x + q.x) / 2 - x, (p.y + q.y) / 2 - y, Math.hypot(q.x - p.x, q.y - p.y)];
      const out = 1 + (long * 0.72) / Math.hypot(mx, my);
      ctx.quadraticCurveTo(x + mx * out, y + my * out, q.x, q.y);
    } else {
      const [o, r] = [ring[Math.max(0, i - 1)], ring[Math.min(last, i + 2)]];
      ctx.bezierCurveTo(p.x + (q.x - o.x) / 6, p.y + (q.y - o.y) / 6, q.x - (r.x - p.x) / 6, q.y - (r.y - p.y) / 6, q.x, q.y);
    }
  }
  const back = bend(ring[last]);
  ctx.quadraticCurveTo(back.x, back.y, mouth.x, mouth.y);
  ctx.closePath();
}

const around = ({ x, y, rx, ry }: Call, count: number, reach: (angle: number, i: number) => number): Point[] =>
  Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * TAU;
    const r = reach(angle, i);
    return { x: x + Math.cos(angle) * rx * r, y: y + Math.sin(angle) * ry * r };
  });

/** Parallel waves across the whole balloon */
function waves({ pen, x, y, rx, ry }: Call, colors: string[], step: number, width: number, high: number, long: number, tilt = 0) {
  pen.at(x, y, 1, tilt, () => {
    const count = Math.ceil((ry * 1.5) / step);
    for (let k = -count; k <= count; k++) {
      let path = '';
      for (let px = -rx * 1.5; px <= rx * 1.5; px += long / 2) {
        const up = Math.round(px / (long / 2)) % 2 ? 1 : -1;
        path += path ? `Q${px - long / 4} ${k * step + up * high * 2} ${px} ${k * step}` : `M${px} ${k * step}`;
      }
      pen.line(colors[((k % colors.length) + colors.length) % colors.length], width, path);
    }
  });
}

/** Deep and slow: a heavy round balloon with fat waves */
function moo(call: Call): Balloon {
  const { pen, loud, a, b } = call;
  const points = around(call, 22, (angle) => 1 / Math.pow(Math.abs(Math.cos(angle)) ** 2.7 + Math.abs(Math.sin(angle)) ** 2.7, 1 / 2.7));
  return {
    outline: () => tracePointed(pen.ctx, call, points, 'smooth', 0.3),
    filling: () => waves(call, [a, b], 21, 11, 5 + loud * 9, 54),
  };
}

/** Trembling: a shaky outline and nervous zigzag lines */
function yowl(call: Call): Balloon {
  const { pen, loud, a, b, x, y, rx, ry } = call;
  const points = around(call, 60, (_, i) => 0.98 + (i % 2 ? 1 : -1) * (0.025 + loud * 0.045));
  return {
    outline: () => tracePointed(pen.ctx, call, points, 'smooth', 0.2),
    filling: () => {
      for (let ring = 5; ring > 0; ring--) {
        const count = 12 + ring * 6;
        let path = '';
        for (let i = 0; i <= count; i++) {
          const angle = (i / count) * TAU;
          const r = ring * 0.2 + (i % 2 ? 1 : -1) * (0.02 + loud * 0.05) - 0.06;
          path += `${i ? 'L' : 'M'}${(x + Math.cos(angle) * rx * r).toFixed(1)} ${(y + Math.sin(angle) * ry * r).toFixed(1)}`;
        }
        pen.line(ring % 2 ? a : b, 4.4, `${path}Z`);
      }
    },
  };
}

/** Sharp and piercing: long spikes, and rays that start at the beak */
function crow(call: Call): Balloon {
  const { pen, loud, a, b, x, y, rx, ry, mouth, random } = call;
  const rolls = Array.from({ length: 30 }, random);
  const count = 15;
  const points = around(call, count * 2, (_, i) => (i % 2 ? 0.7 : 0.98 + loud * 0.2 + rolls[i] * 0.18));
  return {
    sharp: true,
    outline: () => tracePointed(pen.ctx, call, points, 'straight', 0.2),
    filling: () => {
      const from = Math.atan2(y - mouth.y, x - mouth.x);
      const far = (rx + ry) * 3;
      for (let i = -6; i <= 6; i++) {
        const at = from + i * 0.17;
        const half = 0.022 + loud * 0.032;
        pen.fill(i % 2 ? a : b, `M${mouth.x} ${mouth.y}L${mouth.x + Math.cos(at - half) * far} ${mouth.y + Math.sin(at - half) * far}L${mouth.x + Math.cos(at + half) * far} ${mouth.y + Math.sin(at + half) * far}Z`);
      }
    },
  };
}

/** Flat and pushy: an angular balloon with fat arrows that march outwards */
function honk(call: Call): Balloon {
  const { pen, loud, a, b, x, y, rx, ry } = call;
  const corners = [[-0.96, -0.5], [-0.6, -0.96], [0.62, -1], [1, -0.62], [0.94, 0.58], [0.58, 0.98], [-0.5, 0.94], [-1, 0.5]];
  const points = corners.flatMap(([cx, cy], i) => {
    const [nx, ny] = corners[(i + 1) % corners.length];
    return [0, 0.34, 0.67].map((t) => ({ x: x + mix(cx, nx, t) * rx, y: y + mix(cy, ny, t) * ry }));
  });
  return {
    sharp: true,
    outline: () => tracePointed(pen.ctx, call, points, 'straight', 0.2),
    filling: () => {
      const w = 7 + loud * 7;
      for (let i = -5; i < 7; i++) {
        const px = x - rx + i * 22;
        pen.fill(i % 2 ? a : b, `M${px} ${y - ry * 1.2}L${px + 26} ${y}L${px} ${y + ry * 1.2}L${px + w} ${y + ry * 1.2}L${px + 26 + w} ${y}L${px + w} ${y - ry * 1.2}Z`);
      }
    },
  };
}

/** Bubbly: round bumps and rings of dots that swell */
function croak(call: Call): Balloon {
  const { pen, loud, a, b, x, y, rx, ry } = call;
  const points = around(call, 11, () => 0.86);
  return {
    outline: () => tracePointed(pen.ctx, call, points, 'bumps', 0.3),
    filling: () => {
      pen.fill(b, `E${x} ${y} ${6 + loud * 6} ${6 + loud * 6}`);
      for (let ring = 1; ring < 6; ring++) {
        const count = ring * 7;
        let path = '';
        for (let i = 0; i < count; i++) {
          const angle = ((i + ring * 0.5) / count) * TAU;
          const r = 2 + loud * 3.4 + ring * 0.3;
          path += `E${(x + Math.cos(angle) * rx * ring * 0.235).toFixed(1)} ${(y + Math.sin(angle) * ry * ring * 0.25).toFixed(1)} ${r} ${r}`;
        }
        pen.fill(ring % 2 ? a : b, path);
      }
    },
  };
}

/** Sweet: a cloud full of notes */
function trill(call: Call): Balloon {
  const { pen, loud, a, b, x, y, rx, ry, flip, random } = call;
  const rolls = Array.from({ length: 24 }, random);
  const points = around(call, 13, () => 0.88);
  return {
    outline: () => tracePointed(pen.ctx, call, points, 'bumps', 0.26),
    filling: () => {
      waves(call, [lerpColor(call.fill, a, 0.3)], 9, 1.6, 3 + loud * 5, 70, -0.16);
      const spots = [[-0.55, 0.1], [-0.16, -0.38], [0.02, 0.34], [0.36, -0.12], [0.68, 0.32], [0.62, -0.5], [-0.62, -0.5]];
      spots.forEach(([px, py], i) => {
        pen.at(x + px * rx, y + py * ry, (0.78 + rolls[i] * 0.3) * (0.75 + loud * 0.45), (rolls[i + 8] - 0.5) * 0.5, () => {
          pen.ctx.scale(flip, 1);
          drawNote(pen, i % 2 ? a : b, i % 3 === 0);
        });
      });
    },
  };
}

function drawNote(pen: Pen, color: string, pair: boolean) {
  if (pair) {
    pen.line(color, 3, 'M-3 8L-3 -10M13 5L13 -13');
    pen.fill(color, 'M-4.5 -13L14.5 -16L14.5 -9L-4.5 -6ZE-7.4 8 5.6 4.2 -0.4E8.6 5 5.6 4.2 -0.4');
  } else {
    pen.line(color, 3, 'M4 8L4 -14Q8 -6 13 -4Q14 1 11 5');
    pen.fill(color, 'E-0.6 8 5.8 4.4 -0.4');
  }
}

/** Dry and rattling: a long box with saw teeth, full of ticks */
function chirr(call: Call): Balloon {
  const { pen, loud, a, b, x, y, rx, ry } = call;
  const tooth = 0.1 + loud * 0.12;
  const points: Point[] = [];
  const side = (x0: number, y0: number, x1: number, y1: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const out = i % 2 ? 1 : 1 + tooth;
      points.push({ x: x + mix(x0, x1, i / count) * rx * (x0 === x1 ? 1 + (out - 1) * 0.6 : 1), y: y + mix(y0, y1, i / count) * ry * (y0 === y1 ? out : 1) });
    }
  };
  side(-0.96, -0.7, 0.96, -0.7, 18);
  side(0.96, -0.7, 0.96, 0.7, 8);
  side(0.96, 0.7, -0.96, 0.7, 18);
  side(-0.96, 0.7, -0.96, -0.7, 8);
  return {
    sharp: true,
    outline: () => tracePointed(pen.ctx, call, points, 'straight', 0.16),
    filling: () => {
      for (let row = -2; row <= 2; row++) {
        let path = '';
        for (let i = -9; i <= 9; i++) {
          const px = x + (i + (row % 2 ? 0.5 : 0)) * rx * 0.115;
          const py = y + row * ry * 0.3;
          path += `M${px - 1.5} ${py - 2 - loud * 4}L${px + 1.5} ${py + 2 + loud * 4}`;
        }
        pen.line(row % 2 ? a : b, 3, path);
      }
    },
  };
}

/** Long and deep: a plume that swells and bends, with streaks along it */
function howl(call: Call): Balloon {
  const { pen, loud, a, b, x, y, rx, ry, mouth } = call;
  const [p1, p2, p3] = [{ x: mouth.x + 8, y: y - ry * 0.95 }, { x: x + rx * 0.1, y: y + ry * 1.15 }, { x: x + rx * 0.94, y: y - ry * 0.12 }];
  const steps = 26;
  const spine = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    const at = (k: 'x' | 'y') => u * u * u * mouth[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k];
    const slope = (k: 'x' | 'y') => u * u * (p1[k] - mouth[k]) + 2 * u * t * (p2[k] - p1[k]) + t * t * (p3[k] - p2[k]);
    const long = Math.hypot(slope('x'), slope('y')) || 1;
    const half = ry * (0.03 + 0.68 * Math.pow(Math.sin(Math.min(1, t * 1.12) * Math.PI * 0.5), 1.25)) * (1 + Math.sin(t * 21) * 0.05 * loud);
    return { x: at('x'), y: at('y'), nx: -slope('y') / long, ny: slope('x') / long, half };
  });
  const edge = (s: number) => spine.map((p) => ({ x: p.x + p.nx * p.half * s, y: p.y + p.ny * p.half * s }));
  const [left, right] = [edge(-1), edge(1)];
  return {
    outline: () => {
      const end = spine[steps];
      pen.ctx.moveTo(mouth.x, mouth.y);
      for (const p of left) pen.ctx.lineTo(p.x, p.y);
      pen.ctx.arc(end.x, end.y, end.half, Math.atan2(left[steps].y - end.y, left[steps].x - end.x), Math.atan2(right[steps].y - end.y, right[steps].x - end.x));
      for (const p of [...right].reverse()) pen.ctx.lineTo(p.x, p.y);
      pen.ctx.closePath();
    },
    filling: () => {
      const text = (points: Point[]) => `W${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')}`;
      const count = 2 + Math.round(loud * 2);
      for (let i = -count; i <= count; i++) {
        const points = edge((i / (count + 0.6)) * 1.04).slice(i % 2 ? 7 : 4, i % 2 ? steps - 1 : steps + 1);
        pen.line(i % 2 ? a : b, 3 + loud * 3.4, text(points));
      }
    },
  };
}

const LEADS: Singer[] = [wolf, rooster, cow, cat, goose];
const CHOIR: Singer[] = [songbird, frog, cricket, cat, songbird, goose, frog];

// scheme-mode: semantic — bg, the strongest palette colour as ink, the rest for coats and balloons
export const animalSpeechChorus: PatternGenerator = {
  name: 'animal-speech-chorus',
  displayName: 'Animal Speech Chorus',
  description:
    'A noisy animal choir: a howling wolf, a mooing cow, a crowing rooster, cats, geese, frogs, birds and crickets call at once. Each voice is a speech balloon of its own shape, filled with waves, notes, spikes, arrows or dots.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const animals = getParam(options, paramDefs, 'animals');
    const loudness = getParam(options, paramDefs, 'loudness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const darkPaper = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, ink] = darkPaper ? [strongest, bg] : [bg, strongest];
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.45))];
    for (const t of [0.4, 0.66, 0.2]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const edge = darkPaper ? light : ink;
    const pale = darkPaper ? light : lerpColor(light, '#ffffff', 0.45);

    // Singers shrink more slowly once they get small, so their voices stay readable.
    const short = Math.min(width, height);
    const unit = Math.hypot(short / granularity, 160) * 0.97;
    const items = tossLayout(rand, {
      width,
      height,
      granularity: short / unit,
      gap: 0.006,
      tiers: [
        { radius: 0.27, jitter: 0.05 },
        { radius: 0.155, jitter: 0.1, fill: animals },
        { radius: 0.036, jitter: 0.3, fill: 0.55 },
        { radius: 0.011, jitter: 0.4, fill: 0.25 },
      ],
    });
    const shift = Math.floor(whole() * 97);

    // Sound that rolls over the whole field
    for (const { x, y, r, tier, rand: random } of items) {
      if (tier > 0) continue;
      const own = forkRand(random);
      const tint = colors[Math.floor(own() * colors.length)];
      ctx.fillStyle = lerpColor(bg, tint, darkPaper ? 0.14 : 0.13);
      ctx.beginPath();
      ctx.arc(x, y, r * 1.02, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = r * (0.02 + loudness * 0.08);
      ctx.beginPath();
      ctx.arc(x, y, r * (1.08 + loudness * 0.07), 0, TAU);
      ctx.stroke();
    }

    for (const { x, y, r, tier, rand: random } of items.sort((p, q) => q.tier - p.tier || p.y - q.y)) {
      const [tint, kind, flipRoll, fillRoll, leanRoll, wideRoll] = Array.from({ length: 6 }, random);
      const start = Math.floor(tint * colors.length);
      const turned = colors.map((_, i) => colors[(i + start) % colors.length]);
      ctx.save();
      ctx.translate(x, y);
      if (tier > 1) {
        ctx.scale(r / 14, r / 14);
        const pen = new Pen(ctx, r / 14, bg);
        ctx.rotate((leanRoll - 0.5) * 0.6);
        if (tier === 3 || kind < 0.25) pen.fill(turned[0], 'E0 0 7 7');
        else if (kind < 0.62) drawNote(pen, turned[0], kind < 0.42);
        else if (kind < 0.8) pen.line(turned[0], 3.4, 'M-14 0Q-9 -11 -4.5 0Q0 11 4.5 0Q9 -11 14 0');
        else pen.fill(turned[0], 'M0 -14L3 -4L13 -7L5 1L11 11L1 6L-6 14L-5 3L-14 1L-5 -4Z');
        ctx.restore();
        continue;
      }

      const cell = tier === 0 ? 0.55 : 0.32;
      const [col, row] = [Math.floor((x - width / 2) / unit / cell), Math.floor((y - height / 2) / unit / cell)];
      const cast = tier === 0 ? LEADS : CHOIR;
      const kinds = Math.max(2, Math.ceil(cast.length * Math.min(1, animals * 1.6 - 0.36)));
      const singer = cast[((((col + row * 2 + tier + shift) % kinds) + kinds) % kinds + shift) % cast.length];
      const scale = (r / 100) * 1.1;
      const flip = flipRoll < 0.5 ? -1 : 1;
      ctx.scale(scale * flip, scale);
      const pen = new Pen(ctx, scale, ink);

      const seen = (color: string, least = 1.5) => contrastingColor(color, [...turned.slice(1), ink, light], least);
      const a = turned[0];
      const b = seen(a);
      const coat: Coat = {
        a,
        b,
        c: contrastingColor(a, [nearestHue(turned, 40), ...turned.slice(1), light], 1.35),
        pale,
        ink,
        leaf: contrastingColor(bg, [nearestHue(turned, 135), ...turned], 1.4),
        mouth: ink,
        tongue: contrastingColor(ink, [nearestHue(turned, 5), light], 1.8),
      };
      const size = singer.scale * 0.93;
      const [ax, ay] = [-38, 42];
      const fills = [pale, ...turned.slice(1), pale];
      const fill = fills[Math.floor(fillRoll * fills.length)];
      const marks = [...turned, light, ink].filter((color) => color !== fill && contrastRatio(color, fill) >= 1.55);
      while (marks.length < 2) marks.push(marks[0] ?? ink);
      const [rx, ry] = [(56 + wideRoll * 8) * balloonSize, (38 + leanRoll * 6) * balloonSize];
      const call: Call = {
        pen,
        x: 100 - rx * 0.98 + (balloonSize - 1) * 40,
        y: -92 + ry * 1.02 - (balloonSize - 1) * 34,
        rx,
        ry,
        mouth: { x: ax + singer.mouth[0] * size, y: ay + singer.mouth[1] * size },
        loud: loudness,
        fill,
        a: marks[0],
        b: marks[1],
        flip,
        random: forkRand(random),
      };
      const balloon = singer.voice(call);
      const stroke = (color: string, w: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(w, 1.4 / scale);
        ctx.lineJoin = balloon.sharp ? 'miter' : 'round';
        ctx.miterLimit = 5;
        ctx.beginPath();
        balloon.outline();
        ctx.stroke();
      };
      // Louder calls throw more echoes
      const echoes = Math.round(loudness * 2.4);
      for (let i = echoes; i > 0; i--) {
        stroke(bg, 8 + i * 11);
        stroke(marks[i % 2] === bg ? edge : lerpColor(bg, marks[i % 2], 0.85), 4 + i * 11);
      }
      stroke(bg, 10);
      stroke(edge, 5.4);
      ctx.save();
      ctx.beginPath();
      balloon.outline();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.clip();
      balloon.filling();
      ctx.restore();
      stroke(edge, 2.6);

      ctx.save();
      ctx.translate(ax, ay);
      ctx.scale(size, size);
      singer.draw(new Pen(ctx, scale * size, ink), coat);
      ctx.restore();
      ctx.restore();
    }
  },
};
