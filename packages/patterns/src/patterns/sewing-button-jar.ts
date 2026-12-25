import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Point, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'buttonSize', label: 'Button Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'holeMix', label: 'Four-Hole Share', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'notions', label: 'Reels, Pins and Needles', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

interface Basket {
  ctx: Ctx;
  bg: string;
  pale: string;
  ink: string;
  shade: string;
  wood: Tone;
  metal: Tone;
}

/** One thing, about 1 in radius. */
interface Piece extends Basket {
  px: number;
  tone: Tone;
  second: Tone;
  thread: string;
  four: boolean;
  stitch: number;
  style: number;
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function clipped(ctx: Ctx, outline: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

const polar = (turn: number, r: number): [number, number] => [Math.cos(turn) * r, Math.sin(turn) * r];

// ── Outlines ────────────────────────────────────────────────────────────────

type Outline = (ctx: Ctx) => void;

const round: Outline = (ctx) => ctx.arc(0, 0, 1, 0, TAU);

const scalloped: Outline = (ctx) => {
  const lobes = 9;
  for (let i = 0; i < lobes; i++) {
    const [from, to] = [(i / lobes) * TAU, ((i + 1) / lobes) * TAU];
    if (i === 0) ctx.moveTo(...polar(from, 0.86));
    ctx.bezierCurveTo(...polar(from + 0.04, 1.08), ...polar(to - 0.04, 1.08), ...polar(to, 0.86));
  }
  ctx.closePath();
};

const petals: Outline = (ctx) => {
  const count = 6;
  for (let i = 0; i < count; i++) {
    const [from, to] = [(i / count) * TAU, ((i + 1) / count) * TAU];
    if (i === 0) ctx.moveTo(...polar(from, 0.6));
    ctx.bezierCurveTo(...polar(from - 0.06, 1.18), ...polar(to + 0.06, 1.18), ...polar(to, 0.6));
  }
  ctx.closePath();
};

const heart: Outline = (ctx) => {
  ctx.moveTo(0, 0.98);
  ctx.bezierCurveTo(-1.36, 0.06, -1.02, -0.98, -0.42, -0.9);
  ctx.quadraticCurveTo(-0.1, -0.86, 0, -0.56);
  ctx.quadraticCurveTo(0.1, -0.86, 0.42, -0.9);
  ctx.bezierCurveTo(1.02, -0.98, 1.36, 0.06, 0, 0.98);
};

const squarish: Outline = (ctx) => {
  ctx.moveTo(0, -0.88);
  for (const [cx, cy, x, y] of [[0.88, -0.88, 0.88, 0], [0.88, 0.88, 0, 0.88], [-0.88, 0.88, -0.88, 0], [-0.88, -0.88, 0, -0.88]]) {
    ctx.bezierCurveTo(x === 0 ? cx : cx * 0.72, x === 0 ? cy * 0.72 : cy, cx, cy * 0.72 * (x === 0 ? 1.39 : 1), x, y);
  }
  ctx.closePath();
};

const capsule: Outline = (ctx) => {
  ctx.moveTo(-0.72, -0.3);
  ctx.quadraticCurveTo(0, -0.42, 0.72, -0.3);
  ctx.bezierCurveTo(1.08, -0.24, 1.08, 0.24, 0.72, 0.3);
  ctx.quadraticCurveTo(0, 0.42, -0.72, 0.3);
  ctx.bezierCurveTo(-1.08, 0.24, -1.08, -0.24, -0.72, -0.3);
};

/** Draws two soft shadows under a shape. `turn` undoes the piece's own rotation, so all shadows fall one way. */
function shadow(piece: Pick<Piece, 'ctx' | 'shade' | 'px'>, turn: number, outline: Outline, height = 1) {
  const { ctx, shade } = piece;
  for (const [reach, alpha, grow] of [[0.17, 0.12, 1.05], [0.09, 0.17, 1.01]]) {
    ctx.save();
    ctx.globalAlpha = alpha;
    const [dx, dy] = [reach * height * 0.6, reach * height];
    ctx.translate(dx * Math.cos(turn) + dy * Math.sin(turn), -dx * Math.sin(turn) + dy * Math.cos(turn));
    ctx.scale(grow, grow);
    paint(ctx, shade, () => outline(ctx));
    ctx.restore();
  }
}

/** The body: a thick edge in shade, the face, and a rim of light. */
function body(piece: Piece, turn: number, outline: Outline, face = piece.tone) {
  const { ctx } = piece;
  shadow(piece, turn, outline);
  ctx.save();
  ctx.translate(0.05 * Math.sin(turn) + 0.02 * Math.cos(turn), 0.05 * Math.cos(turn) - 0.02 * Math.sin(turn));
  paint(ctx, face.deep, () => outline(ctx));
  ctx.restore();
  ctx.save();
  ctx.scale(0.975, 0.975);
  paint(ctx, face.mid, () => outline(ctx));
  ctx.restore();
}

/** A shine that always comes from the upper left. */
function shine(piece: Piece, turn: number, r: number, width = 0.07) {
  const { ctx, pale, px } = piece;
  if (px < 9) return;
  ctx.save();
  ctx.rotate(-turn);
  ctx.globalAlpha = 0.72;
  stroke(ctx, pale, width, () => ctx.arc(0, 0, r, Math.PI * 1.08, Math.PI * 1.42));
  stroke(ctx, pale, width, () => ctx.arc(0, 0, r, Math.PI * 1.5, Math.PI * 1.53));
  ctx.restore();
}

// ── Holes and thread ────────────────────────────────────────────────────────

function holePlaces(four: boolean, spread: number): Point[] {
  return four
    ? [{ x: -spread, y: -spread }, { x: spread, y: -spread }, { x: spread, y: spread }, { x: -spread, y: spread }]
    : [{ x: -spread * 1.2, y: 0 }, { x: spread * 1.2, y: 0 }];
}

function holes(piece: Piece, spread = 0.2, size = 0.1) {
  const { ctx, px, four, stitch, thread, tone, ink, bg } = piece;
  if (px < 5) return;
  const list = holePlaces(four, spread);
  const dark = contrastingColor(tone.mid, [lerpColor(ink, tone.mid, 0.12), bg, tone.light], 2);
  if (px > 26) for (const { x, y } of list) disc(ctx, tone.light, x + size * 0.12, y + size * 0.26, size * 1.08);
  for (const { x, y } of list) disc(ctx, dark, x, y, size);
  if (stitch < 0.3 || px < 14) return;
  const runs: [number, number][] = !four ? [[0, 1]] : stitch < 0.55 ? [[0, 1], [3, 2]] : stitch < 0.82 ? [[0, 2], [1, 3]] : [[0, 1], [1, 2], [2, 3], [3, 0]];
  for (const [from, to] of runs) {
    const [a, b] = [list[from], list[to]];
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    const [nx, ny] = [-(b.y - a.y) / long, (b.x - a.x) / long];
    const strands = px > 30 ? [-0.36, 0.36] : [0];
    stroke(ctx, lerpColor(tone.deep, ink, 0.3), size * 1.5, () => {
      ctx.moveTo(a.x + size * 0.1, a.y + size * 0.3);
      ctx.lineTo(b.x + size * 0.1, b.y + size * 0.3);
    });
    for (const side of strands) {
      stroke(ctx, side < 0 ? lerpColor(thread, piece.pale, 0.25) : thread, size * (strands.length > 1 ? 0.66 : 1.2), () => {
        ctx.moveTo(a.x + nx * side * size, a.y + ny * side * size);
        ctx.lineTo(b.x + nx * side * size, b.y + ny * side * size);
      });
    }
  }
}

// ── Buttons ─────────────────────────────────────────────────────────────────

type Draw = (piece: Piece, turn: number) => void;

const classic: Draw = (piece, turn) => {
  const { ctx, px, tone, second, style } = piece;
  body(piece, turn, round);
  if (px > 9) {
    if (style < 0.2) {
      // Two colours: a rim in another plastic.
      disc(ctx, second.mid, 0, 0, 0.7);
      const inner = { ...piece, tone: second };
      stroke(ctx, second.deep, 0.05, () => ctx.arc(0, 0, 0.7, 0, TAU));
      shine(piece, turn, 0.84);
      holes(inner);
      return;
    }
    stroke(ctx, tone.deep, 0.055, () => ctx.arc(0, 0, 0.7, 0, TAU));
    if (px > 22) {
      if (style < 0.4) {
        ctx.fillStyle = tone.light;
        for (let i = 0; i < 20; i++) {
          ctx.beginPath();
          ctx.arc(...polar((i / 20) * TAU, 0.845), 0.05, 0, TAU);
          ctx.fill();
        }
      } else if (style < 0.6) {
        stroke(ctx, tone.deep, 0.04, () => {
          for (let i = 0; i < 28; i++) {
            ctx.moveTo(...polar((i / 28) * TAU, 0.78));
            ctx.lineTo(...polar((i / 28) * TAU + 0.07, 0.91));
          }
        });
      } else if (style < 0.8) stroke(ctx, tone.light, 0.035, () => ctx.arc(0, 0, 0.6, 0, TAU));
    }
  }
  shine(piece, turn, 0.84);
  holes(piece);
};

/** Horn or shell: cloudy bands run through the button. */
const horn: Draw = (piece, turn) => {
  const { ctx, px, tone, style } = piece;
  body(piece, turn, round);
  if (px > 12) {
    ctx.save();
    ctx.globalAlpha = 0.62;
    clipped(ctx, () => ctx.arc(0, 0, 0.97, 0, TAU), () => {
      for (const [y, wide, color] of [[-0.62, 0.2, tone.light], [-0.18, 0.12, tone.deep], [0.22, 0.26, tone.light], [0.7, 0.14, tone.deep]] as const) {
        stroke(ctx, color, wide, () => {
          ctx.moveTo(-1.1, y + 0.1);
          ctx.bezierCurveTo(-0.5, y - 0.3 - style * 0.2, 0.1, y + 0.36, 1.1, y - 0.2);
        });
      }
    });
    ctx.restore();
    stroke(ctx, tone.deep, 0.045, () => ctx.arc(0, 0, 0.54, 0, TAU));
    if (px > 30) stroke(ctx, tone.light, 0.03, () => ctx.arc(0, 0.025, 0.575, 0, TAU));
  }
  shine(piece, turn, 0.86);
  holes(piece, 0.185, 0.095);
};

const scallop: Draw = (piece, turn) => {
  const { ctx, px, tone, second } = piece;
  body(piece, turn, scalloped);
  if (px > 10) {
    if (piece.style < 0.5) disc(ctx, second.mid, 0, 0, 0.62);
    stroke(ctx, piece.style < 0.5 ? second.deep : tone.deep, 0.05, () => ctx.arc(0, 0, 0.62, 0, TAU));
    if (px > 22) for (let i = 0; i < 9; i++) disc(ctx, tone.light, ...polar(((i + 0.5) / 9) * TAU, 0.79), 0.052);
  }
  shine(piece, turn, 0.72, 0.05);
  holes(piece.style < 0.5 ? { ...piece, tone: second } : piece, 0.19, 0.095);
};

const flower: Draw = (piece, turn) => {
  const { ctx, px, tone, second } = piece;
  body(piece, turn, petals);
  if (px > 12) {
    stroke(ctx, tone.deep, 0.045, () => {
      for (let i = 0; i < 6; i++) {
        ctx.moveTo(...polar((i / 6) * TAU, 0.42));
        ctx.lineTo(...polar((i / 6) * TAU, 0.62));
      }
    });
    stroke(ctx, tone.light, 0.055, () => {
      for (let i = 0; i < 6; i++) {
        const mid = ((i + 0.5) / 6) * TAU;
        ctx.moveTo(...polar(mid - 0.2, 0.84));
        ctx.quadraticCurveTo(...polar(mid, 0.95), ...polar(mid + 0.2, 0.84));
      }
    });
  }
  disc(ctx, second.deep, 0.015, 0.03, 0.46);
  disc(ctx, second.mid, 0, 0, 0.44);
  holes({ ...piece, tone: second }, 0.155, 0.082);
};

const heartShape: Draw = (piece, turn) => {
  const { ctx, px, tone } = piece;
  body(piece, turn, heart);
  if (px > 14) {
    ctx.save();
    ctx.scale(0.78, 0.78);
    ctx.translate(0, -0.02);
    stroke(ctx, tone.light, 0.05, () => heart(ctx));
    ctx.restore();
  }
  ctx.save();
  ctx.translate(0, -0.12);
  holes(piece, 0.18, 0.095);
  ctx.restore();
};

const square: Draw = (piece, turn) => {
  const { ctx, px, tone, second } = piece;
  body(piece, turn, squarish);
  if (px > 14) {
    ctx.save();
    ctx.scale(0.7, 0.7);
    if (piece.style < 0.5) paint(ctx, second.mid, () => squarish(ctx));
    stroke(ctx, piece.style < 0.5 ? second.deep : tone.deep, 0.07, () => squarish(ctx));
    ctx.restore();
  }
  holes(piece.style < 0.5 && px > 14 ? { ...piece, tone: second } : piece, 0.19, 0.095);
};

/** A domed button covered with printed cloth. */
const fabric: Draw = (piece, turn) => {
  const { ctx, px, tone, second, style, pale } = piece;
  const print = px > 12 ? style : 1;
  const cloth: Tone = style < 0.62 ? { mid: lerpColor(pale, tone.mid, 0.12), light: pale, deep: tone.deep } : tone;
  body(piece, turn, round, cloth);
  clipped(ctx, () => ctx.arc(0, 0, 0.965, 0, TAU), () => {
    if (print < 0.3) {
      // Gingham.
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = tone.mid;
      for (let i = -2; i <= 2; i++) {
        ctx.fillRect(i * 0.44 - 0.11, -1, 0.22, 2);
        ctx.fillRect(-1, i * 0.44 - 0.11, 2, 0.22);
      }
      ctx.globalAlpha = 1;
    } else if (print < 0.62) {
      // Sprigged cloth.
      for (const [x, y] of [[0, 0], [-0.62, -0.34], [0.6, -0.44], [0.06, -0.72], [-0.52, 0.42], [0.62, 0.34], [0.02, 0.72]]) {
        for (let i = 0; i < 5; i++) disc(ctx, tone.mid, x + Math.cos((i / 5) * TAU) * 0.12, y + Math.sin((i / 5) * TAU) * 0.12, 0.085);
        disc(ctx, second.mid, x, y, 0.07);
      }
    } else if (print < 0.8) {
      stroke(ctx, tone.light, 0.11, () => {
        for (let i = -3; i <= 3; i++) {
          ctx.moveTo(i * 0.32 - 0.5, -1);
          ctx.lineTo(i * 0.32 + 0.5, 1);
        }
      });
    } else if (print < 1) {
      ctx.fillStyle = tone.light;
      for (let row = -3; row <= 3; row++) {
        for (let i = -3; i <= 3; i++) {
          ctx.beginPath();
          ctx.arc((i + (row & 1) * 0.5) * 0.36, row * 0.31, 0.075, 0, TAU);
          ctx.fill();
        }
      }
    }
    // The dome falls away on the shaded side.
    ctx.rotate(-turn);
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = piece.ink;
    ctx.beginPath();
    ctx.arc(0, 0, 1.1, 0, TAU);
    ctx.arc(-0.14, -0.2, 0.98, 0, TAU);
    ctx.fill('evenodd');
  });
  if (px > 24) {
    ctx.save();
    ctx.setLineDash([0.09, 0.1]);
    stroke(ctx, cloth.deep, 0.035, () => ctx.arc(0, 0, 0.86, 0, TAU));
    ctx.restore();
  }
  shine(piece, turn, 0.68, 0.085);
};

/** A pressed metal button without holes. */
const shank: Draw = (piece, turn) => {
  const { ctx, px, metal, style } = piece;
  body(piece, turn, round, metal);
  if (px > 12) {
    ctx.fillStyle = metal.light;
    for (let i = 0; i < 22; i++) {
      ctx.beginPath();
      ctx.ellipse(...polar((i / 22) * TAU, 0.85), 0.085, 0.045, (i / 22) * TAU + 0.8, 0, TAU);
      ctx.fill();
    }
    disc(ctx, metal.deep, 0, 0, 0.7);
    disc(ctx, metal.mid, 0, 0.02, 0.655);
    const points = style < 0.5 ? 5 : 8;
    paint(ctx, metal.light, () => {
      for (let i = 0; i < points * 2; i++) ctx.lineTo(...polar((i / (points * 2)) * TAU - Math.PI / 2, i % 2 ? 0.22 : 0.52));
      ctx.closePath();
    });
    disc(ctx, metal.deep, 0, 0, 0.1);
  }
  shine(piece, turn, 0.92, 0.05);
};

const toggle: Draw = (piece, turn) => {
  const { ctx, px, wood, thread } = piece;
  body(piece, turn, capsule, wood);
  if (px > 14) {
    stroke(ctx, wood.deep, 0.045, () => {
      for (const x of [-0.7, -0.6, 0.6, 0.7]) {
        ctx.moveTo(x, -0.27);
        ctx.quadraticCurveTo(x + 0.06, 0, x, 0.27);
      }
      ctx.moveTo(-0.42, 0.16);
      ctx.quadraticCurveTo(0, 0.25, 0.4, 0.17);
    });
    stroke(ctx, wood.light, 0.05, () => {
      ctx.moveTo(-0.48, -0.22);
      ctx.quadraticCurveTo(0, -0.31, 0.44, -0.22);
    });
  }
  if (px < 6) return;
  const dark = contrastingColor(wood.mid, [piece.ink, piece.bg], 2);
  for (const x of [-0.24, 0.24]) disc(ctx, dark, x, 0, 0.105);
  if (px > 12) {
    stroke(ctx, thread, 0.11, () => {
      ctx.moveTo(-0.24, 0);
      ctx.quadraticCurveTo(0, -0.06, 0.24, 0);
    });
  }
};

/** Bobbin seen from the side of its face, with a ring of wound thread. */
const bobbin: Draw = (piece, turn) => {
  const { ctx, px, metal, tone, bg } = piece;
  body(piece, turn, round, metal);
  stroke(ctx, tone.mid, 0.2, () => ctx.arc(0, 0, 0.8, 0, TAU));
  if (px > 20) stroke(ctx, tone.light, 0.03, () => {
    ctx.arc(0, 0, 0.76, 0.3, 5.4);
    ctx.moveTo(...polar(1, 0.85));
    ctx.arc(0, 0, 0.85, 1, 6.6);
  });
  const dark = contrastingColor(metal.mid, [bg, metal.deep], 1.7);
  for (let i = 0; i < 6; i++) disc(ctx, dark, ...polar((i / 6) * TAU, 0.42), 0.105);
  disc(ctx, dark, 0, 0, 0.16);
};

// ── Notions ─────────────────────────────────────────────────────────────────

const reel: Draw = (piece, turn) => {
  const { ctx, px, wood, tone } = piece;
  const box: Outline = (c) => {
    c.moveTo(-0.62, -0.84);
    c.lineTo(0.62, -0.84);
    c.lineTo(0.5, 0);
    c.lineTo(0.62, 0.9);
    c.lineTo(-0.62, 0.9);
    c.lineTo(-0.5, 0);
    c.closePath();
  };
  shadow(piece, turn, box, 1.3);
  const flange = (y: number, thick: number) => {
    paint(ctx, wood.deep, () => {
      ctx.moveTo(-0.64, y);
      ctx.lineTo(-0.64, y + thick);
      ctx.ellipse(0, y + thick, 0.64, 0.17, 0, Math.PI, 0, true);
      ctx.lineTo(0.64, y);
    });
    paint(ctx, wood.mid, () => ctx.ellipse(0, y, 0.64, 0.17, 0, 0, TAU));
  };
  flange(0.72, 0.13);
  const wound = () => {
    ctx.moveTo(-0.5, -0.66);
    ctx.quadraticCurveTo(-0.6, 0, -0.5, 0.68);
    ctx.ellipse(0, 0.68, 0.5, 0.14, 0, Math.PI, 0, true);
    ctx.quadraticCurveTo(0.6, 0, 0.5, -0.66);
    ctx.closePath();
  };
  paint(ctx, tone.mid, wound);
  clipped(ctx, wound, () => {
    ctx.save();
    ctx.globalAlpha = 0.55;
    paint(ctx, tone.deep, () => ctx.rect(0.27, -1, 0.5, 2));
    ctx.restore();
    if (px > 12) {
      const lines = px > 60 ? 13 : px > 28 ? 8 : 5;
      stroke(ctx, tone.deep, Math.max(0.026, 0.9 / px), () => {
        for (let i = 0; i <= lines; i++) {
          const y = -0.72 + (i / lines) * 1.4;
          ctx.moveTo(-0.66, y);
          ctx.quadraticCurveTo(0, y + 0.3, 0.66, y - 0.03);
        }
      });
      stroke(ctx, tone.light, Math.max(0.03, 1 / px), () => {
        for (let i = 0; i < lines; i += 3) {
          const y = -0.68 + ((i + 0.5) / lines) * 1.4;
          ctx.moveTo(-0.44, y + 0.07);
          ctx.quadraticCurveTo(-0.26, y + 0.14, -0.06, y + 0.15);
        }
      });
    }
  });
  flange(-0.84, 0.13);
  if (px > 12) {
    stroke(ctx, wood.light, 0.035, () => ctx.ellipse(0, -0.84, 0.54, 0.125, 0, 0, TAU));
    paint(ctx, wood.deep, () => ctx.ellipse(0, -0.84, 0.2, 0.055, 0, 0, TAU));
  }
};

const thimble: Draw = (piece, turn) => {
  const { ctx, px, metal } = piece;
  const dome: Outline = (c) => {
    c.moveTo(-0.72, 0.72);
    c.bezierCurveTo(-0.68, 0.1, -0.62, -0.88, 0, -0.9);
    c.bezierCurveTo(0.62, -0.88, 0.68, 0.1, 0.72, 0.72);
    c.ellipse(0, 0.72, 0.72, 0.18, 0, 0, Math.PI);
  };
  shadow(piece, turn, dome);
  paint(ctx, metal.mid, () => dome(ctx));
  clipped(ctx, () => dome(ctx), () => {
    ctx.save();
    ctx.globalAlpha = 0.5;
    paint(ctx, metal.deep, () => {
      ctx.moveTo(0.3, -1);
      ctx.quadraticCurveTo(0.42, 0, 0.36, 1);
      ctx.lineTo(1, 1);
      ctx.lineTo(1, -1);
    });
    ctx.restore();
    if (px > 14) {
      ctx.fillStyle = metal.deep;
      for (let row = 0; row < 6; row++) {
        for (let i = -4; i <= 4; i++) {
          const x = (i + (row % 2) * 0.5) * 0.17;
          ctx.beginPath();
          ctx.arc(x, -0.7 + row * 0.17 - x * x * -0.1, 0.044, 0, TAU);
          ctx.fill();
        }
      }
    }
    paint(ctx, piece.tone.mid, () => {
      ctx.moveTo(-1, 0.36);
      ctx.quadraticCurveTo(0, 0.6, 1, 0.36);
      ctx.lineTo(1, 0.56);
      ctx.quadraticCurveTo(0, 0.8, -1, 0.56);
    });
  });
};

const pin: Draw = (piece, turn) => {
  const { ctx, px, metal, tone, shade } = piece;
  const [dx, dy] = [0.05 * Math.cos(turn) + 0.09 * Math.sin(turn), 0.09 * Math.cos(turn) - 0.05 * Math.sin(turn)];
  const wide = Math.max(0.045, 1.2 / px);
  ctx.save();
  ctx.globalAlpha = 0.2;
  stroke(ctx, shade, wide, () => {
    ctx.moveTo(-0.8 + dx, dy);
    ctx.lineTo(1 + dx, dy);
  });
  disc(ctx, shade, -0.8 + dx * 1.4, dy * 1.4, 0.17);
  ctx.restore();
  paint(ctx, metal.mid, () => {
    ctx.moveTo(-0.8, -wide / 2);
    ctx.lineTo(0.8, -wide / 2);
    ctx.lineTo(1.04, 0);
    ctx.lineTo(0.8, wide / 2);
    ctx.lineTo(-0.8, wide / 2);
  });
  disc(ctx, tone.deep, -0.79, 0.015, 0.175);
  disc(ctx, tone.mid, -0.8, 0, 0.165);
  if (px > 20) disc(ctx, tone.light, -0.85, -0.05, 0.045);
};

const safetyPin: Draw = (piece, turn) => {
  const { ctx, px, metal, tone, shade } = piece;
  const wire = () => {
    ctx.moveTo(0.78, -0.22);
    ctx.lineTo(-0.7, -0.25);
    ctx.arc(-0.76, -0.02, 0.2, -1.4, 1.5, true);
    ctx.quadraticCurveTo(0, 0.3, 0.78, 0.2);
  };
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.translate(0.05 * Math.cos(turn) + 0.09 * Math.sin(turn), 0.09 * Math.cos(turn) - 0.05 * Math.sin(turn));
  stroke(ctx, shade, 0.075, wire);
  ctx.restore();
  stroke(ctx, metal.mid, Math.max(0.065, 1.2 / px), wire);
  paint(ctx, tone.deep, () => ctx.roundRect(0.6, -0.33, 0.42, 0.64, 0.17));
  paint(ctx, tone.mid, () => ctx.roundRect(0.6, -0.35, 0.4, 0.61, 0.16));
};

/** A needle with a length of thread that runs through its eye and curls away. */
const needle: Draw = (piece, turn) => {
  const { ctx, px, metal, thread, shade, bg, style } = piece;
  const wide = Math.max(0.055, 1.6 / px);
  const tail = () => {
    ctx.moveTo(-0.9, 0);
    ctx.bezierCurveTo(-1.3, -0.5, -0.7, -0.8, -0.3, -0.52);
    ctx.bezierCurveTo(0.02, -0.28, -0.28, -0.08, -0.4, -0.3);
    ctx.bezierCurveTo(-0.52, -0.62, 0.2, -0.8, 0.5, -0.48 - style * 0.2);
  };
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.translate(0.05 * Math.cos(turn) + 0.09 * Math.sin(turn), 0.09 * Math.cos(turn) - 0.05 * Math.sin(turn));
  stroke(ctx, shade, wide, () => {
    ctx.moveTo(-1, 0);
    ctx.lineTo(0.95, 0);
  });
  ctx.restore();
  paint(ctx, metal.mid, () => {
    ctx.moveTo(-1, 0);
    ctx.quadraticCurveTo(-0.98, -wide * 0.8, -0.84, -wide * 0.75);
    ctx.lineTo(0.5, -wide / 2);
    ctx.lineTo(1.05, 0);
    ctx.lineTo(0.5, wide / 2);
    ctx.lineTo(-0.84, wide * 0.75);
    ctx.quadraticCurveTo(-0.98, wide * 0.8, -1, 0);
  });
  paint(ctx, bg, () => ctx.ellipse(-0.86, 0, 0.075, wide * 0.36, 0, 0, TAU));
  stroke(ctx, thread, Math.max(0.05, 1.2 / px), tail);
};

const BIG: readonly Draw[] = [classic, classic, horn, fabric, classic, scallop, flower];
const MIDDLE: readonly Draw[] = [classic, flower, fabric, horn, heartShape, scallop, classic, shank, square, toggle];
const LITTLE: readonly Draw[] = [classic, classic, scallop, horn, flower, classic, heartShape, fabric];
const LOOSE: readonly Draw[] = [needle, pin, safetyPin, needle, pin, bobbin];

/** Pieces whose thread can start in a hole. */
const HOLED = new Set<Draw>([classic, horn, scallop, square]);

function smoothPath(ctx: Ctx, points: readonly Point[]) {
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b] = [points[i], points[i + 1]];
    ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  const end = points[points.length - 1];
  ctx.lineTo(end.x, end.y);
}

// scheme-mode: semantic — buttons and thread from fgColors, wood and metal from the closest hues
export const sewingButtonJar: PatternGenerator = {
  name: 'sewing-button-jar',
  displayName: 'Sewing Button Jar',
  description:
    'A spilled jar of sewing buttons: two and four holes, raised rims, gingham covers, flowers, hearts and toggles in small heaps, with thread from hole to hole, reels, pins, needles and a thimble.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const buttonSize = getParam(options, paramDefs, 'buttonSize');
    const holeMix = getParam(options, paramDefs, 'holeMix');
    const notions = getParam(options, paramDefs, 'notions');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = withoutColor(visible.length ? visible : fgColors, bg);
    const saturation = (color: string) => rgbToHsl(...hexToRgb(color)).s;
    const strong = pool.filter((color) => saturation(color) >= 30 && contrastRatio(color, pale) >= 1.3);
    const vivid = strong.length ? strong : pool;
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.14) : color;
      return { mid, light: lerpColor(mid, pale, 0.52), deep: lerpColor(mid, ink, dark ? 0.6 : 0.38) };
    };
    const distinct = [...new Set(pool)];
    const dyes = distinct.length < 4 ? distinct.flatMap((color) => [color, lerpColor(color, bg, 0.3), lerpColor(color, bg, 0.52)]) : distinct;
    const tones = dyes.map(tone);
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const greyest = pool.reduce((best, color) => (chroma(color) < chroma(best) ? color : best));
    const steel = lerpColor(greyest, bg, 0.36);
    const metal: Tone = { mid: contrastRatio(steel, bg) < 1.5 ? greyest : steel, light: lerpColor(steel, pale, 0.6), deep: lerpColor(steel, ink, 0.42) };
    const wood = tone(lerpColor(nearestHue(vivid, 32), pale, 0.3));
    const basket: Basket = { ctx, bg, pale, ink, shade: contrastRatio(ink, bg) < 1.25 ? '#000000' : ink, wood, metal };

    const unit = Math.min(width, height) / granularity;
    const places = forkPlaces(rand);
    // Heaps and clearings: smooth noise that belongs to the plane, not to the canvas.
    const corner = (i: number, j: number) => places(0, i, j)();
    const ease = (t: number) => t * t * (3 - 2 * t);
    const heap = (px: number, py: number) => {
      const [x, y] = [(px - width / 2) / unit / 0.42, (py - height / 2) / unit / 0.42];
      const [i, j] = [Math.floor(x), Math.floor(y)];
      const [u, v] = [ease(x - i), ease(y - j)];
      const top = corner(i, j) * (1 - u) + corner(i + 1, j) * u;
      const low = corner(i, j + 1) * (1 - u) + corner(i + 1, j + 1) * u;
      return top * (1 - v) + low * v;
    };

    // Lay the buttons out past the canvas too: what lies there decides where threads run.
    const margin = 0.5 * unit;
    const [wide, tall] = [width + margin * 2, height + margin * 2];
    const buttons = tossLayout(rand, {
      width: wide,
      height: tall,
      granularity: Math.min(wide, tall) / unit,
      gap: -0.016,
      tiers: [
        { radius: 0.158 * buttonSize, jitter: 0.12, fill: 0.72 },
        { radius: 0.096 * buttonSize, jitter: 0.14 },
        { radius: 0.06 * buttonSize, jitter: 0.16 },
        { radius: 0.034 * buttonSize, jitter: 0.2, fill: 0.8 },
      ],
      accept: (x, y, r) => {
        const size = r / unit / buttonSize;
        if (size > 0.125) return true;
        return heap(x - margin, y - margin) > (size > 0.075 ? 0.34 : size > 0.045 ? 0.42 : 0.46);
      },
    }).map((item) => {
      const [kind, color, second, thread, four, stitch, style, isNotion] = Array.from({ length: 8 }, item.rand);
      const list = item.tier === 0 ? BIG : item.tier === 1 ? MIDDLE : LITTLE;
      const loose = isNotion < notions * (item.tier === 0 ? 0.36 : item.tier === 1 ? 0.16 : 0);
      const draw = loose ? (item.tier === 0 ? reel : pick([thimble, bobbin], isNotion / (notions * 0.16))) : pick(list, kind);
      const base = pick(tones, color);
      const others = tones.filter((candidate) => contrastRatio(candidate.mid, base.mid) >= 1.3);
      const piece: Piece = {
        ...basket,
        px: item.r,
        tone: base,
        second: others.length ? pick(others, second) : { mid: base.light, light: pale, deep: base.deep },
        thread: contrastingColor(base.mid, [pick(tones, thread).mid, pale, ink], 1.9),
        four: four < holeMix,
        stitch,
        style,
      };
      // Reels and thimbles look best nearly upright.
      const rotation = draw === reel || draw === thimble ? (item.rotation / TAU - 0.5) * 1.7 : item.rotation;
      return { ...item, x: item.x - margin, y: item.y - margin, rotation, draw, piece };
    });
    type Laid = (typeof buttons)[number];

    const cell = 0.44 * unit;
    const grid = new Map<string, Laid[]>();
    for (const button of buttons) {
      const key = `${Math.floor(button.x / cell)},${Math.floor(button.y / cell)}`;
      const bucket = grid.get(key);
      if (bucket) bucket.push(button);
      else grid.set(key, [button]);
    }
    const near = (x: number, y: number) =>
      [-1, 0, 1].flatMap((dy) => [-1, 0, 1].flatMap((dx) => grid.get(`${Math.floor(x / cell) + dx},${Math.floor(y / cell) + dy}`) ?? []));

    // Needles and pins lie in the clearings; their ends may slip under a button.
    const scattered = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.01,
      tiers: [
        { radius: 0.16, jitter: 0.12 },
        { radius: 0.09, jitter: 0.16 },
      ],
      accept: (x, y, r) => near(x, y).every((button) => Math.hypot(button.x - x, button.y - y) > button.r + r * 0.5),
    });

    const drawAt = ({ x, y, r, rotation }: Pick<TossItem, 'x' | 'y' | 'r' | 'rotation'>, draw: () => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      draw();
      ctx.restore();
    };
    const outside = (x: number, y: number, r: number) => x < -r || x > width + r || y < -r || y > height + r;

    for (const item of scattered) {
      const [there, kind, color, thread, style] = Array.from({ length: 5 }, item.rand);
      if (there > 0.25 + notions * 0.75 || item.r < 5) continue;
      const base = pick(tones, color);
      const draw = pick(LOOSE, kind);
      const yarn = pick(tones, thread).mid;
      drawAt(item, () =>
        draw({ ...basket, px: item.r, tone: base, second: base, thread: contrastRatio(yarn, bg) < 1.5 ? base.mid : yarn, four: false, stitch: 0, style }, item.rotation),
      );
    }

    const strand = Math.max(0.0105 * unit, 1.2);
    const runThread = (points: readonly Point[], color: string) => {
      ctx.save();
      ctx.globalAlpha = 0.2;
      ctx.translate(strand * 0.5, strand * 0.85);
      stroke(ctx, basket.shade, strand, () => smoothPath(ctx, points));
      ctx.restore();
      stroke(ctx, color, strand, () => smoothPath(ctx, points));
    };
    /** Where a thread leaves a button: one of its holes. */
    const holeOf = ({ x, y, r, rotation, piece }: Laid, index: number): Point => {
      const list = holePlaces(piece.four, 0.2);
      const hole = list[index % list.length];
      const [c, s] = [Math.cos(rotation), Math.sin(rotation)];
      return { x: x + (hole.x * c - hole.y * s) * r, y: y + (hole.x * s + hole.y * c) * r };
    };

    /** A loose end that wanders off and rolls up into a curl. */
    const trail = (start: Point, heading: number, long: number, sign: number, color: string) => {
      let { x, y } = start;
      const points: Point[] = [{ x, y }];
      const step = 0.019 * unit;
      const length = 30 + Math.floor(long * 18);
      for (let i = 0; i < length; i++) {
        const t = i / length;
        heading += sign * (t < 0.5 ? Math.sin(t * 15 + long * 3) * 0.2 : 0.1 + (t - 0.5) * 1.05);
        x += Math.cos(heading) * step * (1.25 - t * 0.6);
        y += Math.sin(heading) * step * (1.25 - t * 0.6);
        points.push({ x, y });
      }
      runThread(points, color);
    };

    /** Sew on from one button to the next with a loop on the way, or leave a loose end. */
    const sew = (from: Laid, roll: Rand) => {
      const [there, choice, side, loop, long, turn] = Array.from({ length: 6 }, () => roll());
      const sign = side < 0.5 ? -1 : 1;
      if (from.draw === reel) {
        const [c, s] = [Math.cos(from.rotation), Math.sin(from.rotation)];
        const start = { x: from.x + (sign * 0.46 * c - 0.42 * s) * from.r, y: from.y + (sign * 0.46 * s + 0.42 * c) * from.r };
        const { mid, light } = from.piece.tone;
        trail(start, from.rotation + (sign > 0 ? 0.35 : Math.PI - 0.35), long, sign, contrastRatio(mid, bg) < 1.4 ? light : mid);
        return;
      }
      if (there > 0.72 || !HOLED.has(from.draw)) return;
      const start = holeOf(from, Math.floor(choice * 4));
      const partners = near(from.x, from.y)
        .filter((other) => other !== from && other.tier <= 1 && HOLED.has(other.draw))
        .map((other) => ({ other, far: Math.hypot(other.x - from.x, other.y - from.y) }))
        .filter(({ far }) => far < 0.52 * unit)
        .sort((a, b) => a.far - b.far);
      const color = contrastingColor(from.piece.tone.mid, [from.piece.thread, pale, ink], 1.6);
      const seen = contrastRatio(color, bg) < 1.4 ? contrastingColor(bg, [from.piece.second.mid, ink, pale], 1.6) : color;
      if (!partners.length || choice > 0.72) {
        trail(start, turn * TAU, long, sign, seen);
        return;
      }
      const { other } = partners[Math.floor(long * Math.min(2, partners.length))];
      const end = holeOf(other, Math.floor(turn * 4));
      const [dx, dy] = [end.x - start.x, end.y - start.y];
      const far = Math.hypot(dx, dy);
      const [nx, ny] = [-dy / far, dx / far];
      const ring = (0.045 + loop * 0.035) * unit;
      const points: Point[] = [];
      for (let i = 0; i <= 44; i++) {
        const t = i / 44;
        const around = Math.max(0, Math.min(1, (t - 0.28) / 0.44)) * TAU;
        const bow = Math.sin(t * Math.PI) * far * (0.2 + loop * 0.18) * sign;
        const [a, b] = [Math.sin(around) * ring, (1 - Math.cos(around)) * ring * sign];
        points.push({ x: start.x + dx * t + nx * (bow + b) + (dx / far) * a, y: start.y + dy * t + ny * (bow + b) + (dy / far) * a });
      }
      runThread(points, seen);
    };

    const drawTier = (tier: number) => {
      for (const button of buttons) {
        if (button.tier !== tier || button.r < 3 || outside(button.x, button.y, button.r * 1.3)) continue;
        drawAt(button, () => button.draw(button.piece, button.rotation));
      }
    };
    drawTier(0);
    drawTier(1);
    for (const button of buttons) {
      if (button.tier <= 1 && !outside(button.x, button.y, 0.6 * unit)) sew(button, button.rand);
    }
    drawTier(2);
    drawTier(3);
  },
};
