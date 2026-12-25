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
import { contrastingColor, nearestHue, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'recordSize', label: 'Record Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coverArt', label: 'Cover Art', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'shine', label: 'Groove Shine', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

interface Shop {
  ctx: Ctx;
  bg: string;
  pale: string;
  ink: string;
  shade: string;
  wood: Tone;
  metal: Tone;
  /** Black vinyl, or what stands for it on a dark ground. */
  vinyl: string;
  tones: readonly Tone[];
  coverArt: number;
  shine: number;
}

/** One thing, about 1 in radius, turned by `turn`. */
interface Piece extends Shop {
  px: number;
  turn: number;
  rolls: readonly number[];
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
/** Another even roll taken from a used one. */
const again = (roll: number, times: number) => (roll * times) % 1;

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

function placed(ctx: Ctx, x: number, y: number, size: number, turn: number, draw: () => void) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  draw();
  ctx.restore();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

/** Two soft shadows that fall to the lower right whatever the turn. */
function shadow({ ctx, shade, turn }: Piece, reach: number, outline: () => void) {
  for (const [far, alpha] of [[1.6, 0.09], [0.8, 0.15]]) {
    const d = reach * far;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(d * (0.5 * Math.cos(turn) + Math.sin(turn)), d * (Math.cos(turn) - 0.5 * Math.sin(turn)));
    paint(ctx, shade, outline);
    ctx.restore();
  }
}

// ── Cover art, on a square from -1 to 1 ─────────────────────────────────────

interface Art {
  ctx: Ctx;
  px: number;
  ground: string;
  a: string;
  b: string;
  c: string;
  roll: number;
}

type Cover = (art: Art) => void;

const sunrise: Cover = ({ ctx, a, b, c, ground, roll }) => {
  const y = 0.25 + roll * 0.2;
  disc(ctx, a, 0, y - 0.1, 0.68);
  paint(ctx, ground, () => {
    for (let i = 0; i < 4; i++) ctx.rect(-1, y - 0.28 + i * 0.15, 2, 0.03 + i * 0.018);
  });
  paint(ctx, b, () => ctx.rect(-1, y + 0.16, 2, 1));
  stroke(ctx, c, 0.05, () => {
    for (let i = 0; i < 4; i++) {
      const line = y + 0.3 + i * 0.15;
      ctx.moveTo(-0.5 + i * 0.1, line);
      ctx.lineTo(0.5 - i * 0.12, line);
    }
  });
};

const quarters: Cover = ({ ctx, a, b, c, roll }) => {
  const size = 2 / 3;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const n = Math.floor(again(roll + 0.137, 7 + row * 13 + col * 29) * 8);
      const [x, y] = [-1 + col * size, -1 + row * size];
      const color = [a, b, c][(row + col * 2 + n) % 3];
      const corner = n % 4;
      const [cx, cy] = [x + (corner === 1 || corner === 2 ? size : 0), y + (corner > 1 ? size : 0)];
      paint(ctx, color, () => {
        if (n < 6) {
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, size, (corner / 4) * TAU, ((corner + 1) / 4) * TAU);
        } else if (n === 6) ctx.arc(x + size / 2, y + size / 2, size * 0.36, 0, TAU);
        else {
          ctx.moveTo(x, y + size);
          ctx.lineTo(x + size, y + size);
          ctx.lineTo(x + size, y);
        }
      });
    }
  }
};

const waves: Cover = ({ ctx, a, b, c, roll }) => {
  const colors = [a, b, c];
  for (let i = 0; i < 7; i++) {
    const y = -0.72 + i * 0.27;
    paint(ctx, colors[i % 3], () => {
      ctx.moveTo(-1.1, y);
      ctx.bezierCurveTo(-0.6, y - 0.42 - roll * 0.2, -0.3, y + 0.34, 0.1, y + 0.02);
      ctx.bezierCurveTo(0.5, y - 0.3, 0.7, y + 0.2, 1.1, y - 0.14);
      ctx.lineTo(1.1, y + 0.02);
      ctx.bezierCurveTo(0.7, y + 0.36, 0.5, y - 0.14, 0.1, y + 0.18);
      ctx.bezierCurveTo(-0.3, y + 0.5, -0.6, y - 0.26, -1.1, y + 0.16);
    });
  }
};

const peaks: Cover = ({ ctx, a, b, c, roll }) => {
  disc(ctx, a, 0.36 - roll * 0.72, -0.4, 0.3);
  paint(ctx, b, () => {
    ctx.moveTo(-1.2, 1);
    ctx.lineTo(-0.44, -0.22);
    ctx.lineTo(-0.05, 0.34);
    ctx.lineTo(0.38, -0.36);
    ctx.lineTo(1.2, 1);
  });
  paint(ctx, c, () => {
    ctx.moveTo(-1, 1);
    ctx.lineTo(-1, 0.62);
    ctx.quadraticCurveTo(-0.5, 0.3, 0, 0.6);
    ctx.quadraticCurveTo(0.5, 0.88, 1, 0.52);
    ctx.lineTo(1, 1);
  });
};

const bloom: Cover = ({ ctx, a, b, c, roll }) => {
  placed(ctx, 0, 0.02, 1, roll * 0.8, () => {
    for (let i = 0; i < 8; i++) {
      const turn = (i / 8) * TAU;
      paint(ctx, i % 2 ? b : a, () => ctx.ellipse(Math.cos(turn) * 0.45, Math.sin(turn) * 0.45, 0.34, 0.2, turn, 0, TAU));
    }
  });
  disc(ctx, c, 0, 0.02, 0.24);
};

const burst: Cover = ({ ctx, a, b, c, roll }) => {
  const [x, y] = [-0.5 + roll, 0.62];
  paint(ctx, a, () => {
    for (let i = 0; i < 14; i++) {
      ctx.moveTo(x, y);
      ctx.arc(x, y, 3, (i / 14) * TAU, ((i + 0.5) / 14) * TAU);
      ctx.closePath();
    }
  });
  disc(ctx, b, x, y, 0.5);
  disc(ctx, c, x, y, 0.26);
};

const arches: Cover = ({ ctx, a, b, c, ground, roll }) => {
  const x = roll < 0.5 ? -0.3 : 0.3;
  [a, ground, b, ground, c].forEach((color, i) => {
    const r = 0.92 - i * 0.16;
    paint(ctx, color, () => {
      ctx.arc(x, 0.16, r, Math.PI, 0);
      ctx.lineTo(x + r, 1.1);
      ctx.lineTo(x - r, 1.1);
    });
  });
  disc(ctx, b, -x * 2.1, -0.58, 0.17);
};

const bars: Cover = ({ ctx, a, b, c, roll }) => {
  const colors = [a, b, c];
  for (let i = 0; i < 7; i++) {
    const tall = 0.35 + 1.1 * again(roll + 0.21, 11 + i * 17);
    paint(ctx, colors[i % 3], () => ctx.rect(-0.84 + i * 0.245, 0.78 - tall, 0.19, tall));
  }
  stroke(ctx, a, 0.05, () => {
    ctx.moveTo(-0.84, 0.87);
    ctx.lineTo(0.82, 0.87);
  });
};

const planet: Cover = ({ ctx, a, b, c, roll }) => {
  for (const [x, y, r] of [[-0.72, -0.7, 0.05], [0.66, -0.76, 0.07], [0.78, 0.5, 0.05], [-0.64, 0.74, 0.07], [0.1, 0.84, 0.04], [-0.84, 0.08, 0.04]]) disc(ctx, c, x, y, r);
  placed(ctx, 0, 0, 1, -0.5 + roll * 0.4, () => {
    disc(ctx, a, 0, 0, 0.5);
    clipped(ctx, () => ctx.arc(0, 0, 0.5, 0, TAU), () => paint(ctx, b, () => {
      ctx.rect(-1, -0.24, 2, 0.12);
      ctx.rect(-1, 0.2, 2, 0.14);
    }));
    stroke(ctx, c, 0.085, () => ctx.ellipse(0, 0, 0.84, 0.2, 0, -0.62, Math.PI + 0.62));
  });
};

const leafy: Cover = ({ ctx, a, b, c, roll }) => {
  disc(ctx, c, 0.3 - roll * 0.6, -0.16, 0.46);
  for (const [side, color] of [[-1, a], [1, b]] as const) {
    placed(ctx, side * 0.12, 0.98, 1, side * 0.34, () => {
      stroke(ctx, color, 0.06, () => {
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -1.42);
      });
      for (let i = 0; i < 6; i++) {
        for (const s of [-1, 1]) {
          placed(ctx, 0, -0.3 - i * 0.21, 1, s * 0.75, () => paint(ctx, color, () => {
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(s * 0.02 + 0.11, -0.26, 0, -0.52 + i * 0.045);
            ctx.quadraticCurveTo(-0.11, -0.26, 0, 0);
          }));
        }
      }
    });
  }
};

const steps: Cover = ({ ctx, a, b, c, roll }) => {
  placed(ctx, 0, 0, 1, Math.floor(roll * 4) * (Math.PI / 2), () => {
    [a, b, c].forEach((color, i) => {
      const r = 1.5 - i * 0.46;
      paint(ctx, color, () => {
        ctx.moveTo(-1.1, 1.1);
        ctx.lineTo(-1.1, 1.1 - r);
        ctx.lineTo(-1.1 + r * 0.5, 1.1 - r);
        ctx.lineTo(-1.1 + r * 0.5, 1.1 - r * 0.5);
        ctx.lineTo(-1.1 + r, 1.1 - r * 0.5);
        ctx.lineTo(-1.1 + r, 1.1);
      });
    });
    disc(ctx, c, 0.5, -0.5, 0.26);
  });
};

const COVERS = [sunrise, quarters, waves, peaks, bloom, burst, arches, bars, planet, leafy, steps];

/** Colours of one sleeve: a ground and three that show on it. */
function inksFor({ tones, pale, ink }: Shop, roll: number): Omit<Art, 'ctx' | 'px' | 'roll'> {
  const first = Math.floor(roll * tones.length);
  const all = [...tones.map((tone) => tone.mid), pale];
  const ground = roll * 7 - Math.floor(roll * 7) < 0.3 ? lerpColor(pale, tones[first].mid, 0.14) : tones[first].mid;
  const rest = all.slice(first + 1).concat(all.slice(0, first)).filter((color) => contrastRatio(color, ground) >= 1.4);
  const spare = [pale, ink, lerpColor(ground, pale, 0.5), lerpColor(ground, ink, 0.4)].filter((color) => contrastRatio(color, ground) >= 1.2);
  const inks = [...rest, ...spare];
  return { ground, a: inks[0] ?? ink, b: inks[1] ?? pale, c: inks[2] ?? inks[0] ?? pale };
}

// ── Records ─────────────────────────────────────────────────────────────────

/** A record of radius 1. `big` holes belong to singles. */
function record(piece: Piece, body: string, label: Tone, second: string, turn: number, single = false) {
  const { ctx, px, pale, ink, bg, shine, rolls } = piece;
  const onBody = contrastRatio(body, pale) >= 1.7 ? pale : ink;
  disc(ctx, body, 0, 0, 1);
  const inner = single ? 0.52 : 0.4;
  if (px > 16) {
    // Fine grooves with wider, smooth gaps between the tracks.
    const lines = Math.min(16, Math.floor((px * (0.95 - inner)) / 3.4));
    ctx.save();
    ctx.globalAlpha = 0.17;
    stroke(ctx, onBody, Math.max(0.008, 0.7 / px), () => {
      for (let i = 0; i < lines; i++) {
        const r = inner + 0.06 + ((i + 0.5) / lines) * (0.9 - inner);
        ctx.moveTo(r, 0);
        ctx.arc(0, 0, r, 0, TAU);
      }
    });
    ctx.globalAlpha = 0.55;
    stroke(ctx, lerpColor(body, contrastRatio(body, ink) > 2 ? ink : bg, 0.5), Math.max(0.018, 0.9 / px), () => {
      for (const r of single ? [0.76] : [0.55, 0.7, 0.84]) {
        ctx.moveTo(r, 0);
        ctx.arc(0, 0, r, 0, TAU);
      }
    });
    ctx.restore();
  }
  // Light on the grooves: a pair of soft wedges, always from the same side.
  ctx.save();
  ctx.rotate(-turn - 0.72);
  ctx.fillStyle = onBody;
  for (const [half, alpha] of [[0.46, 0.1], [0.31, 0.13], [0.17, 0.17], [0.07, 0.2]]) {
    ctx.globalAlpha = alpha * (0.25 + shine * 1.05);
    for (const side of [0, Math.PI]) {
      const wide = side ? half * 0.8 : half;
      ctx.beginPath();
      ctx.arc(0, 0, 0.965, side - wide, side + wide);
      ctx.arc(0, 0, inner, side + wide, side - wide, true);
      ctx.fill();
    }
  }
  ctx.restore();
  stroke(ctx, lerpColor(body, onBody, 0.32), Math.max(0.018, 0.8 / px), () => ctx.arc(0, 0, 0.985, 0, TAU));

  const paper = single ? 0.5 : 0.37;
  disc(ctx, label.mid, 0, 0, paper);
  const style = rolls[9];
  if (px > 14) {
    clipped(ctx, () => ctx.arc(0, 0, paper, 0, TAU), () => {
      if (style < 0.3) paint(ctx, second, () => ctx.rect(-1, 0.02, 2, 1));
      else if (style < 0.55) paint(ctx, second, () => {
        ctx.rect(-1, -0.27 * paper, 2, 0.16 * paper);
        ctx.rect(-1, 0.05 * paper, 2, 0.16 * paper);
      });
      else if (style < 0.8) paint(ctx, second, () => {
        for (let i = 0; i < 6; i++) {
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, 1, (i / 6) * TAU, ((i + 0.5) / 6) * TAU);
        }
      });
      else stroke(ctx, second, paper * 0.13, () => ctx.arc(0, 0, paper * 0.76, 0, TAU));
    });
  }
  disc(ctx, bg, 0, 0, single ? 0.2 : Math.max(0.036, 1 / px));
}

function vinylOf(shop: Shop, roll: number, label: number): { body: string; tone: Tone; second: string } {
  const { tones, vinyl, pale, ink } = shop;
  const pressed = roll < 0.3 && tones.length > 2;
  const body = pressed ? pick(tones, roll / 0.3).mid : vinyl;
  const start = Math.floor(label * tones.length);
  const order = tones.map((_, i) => tones[(start + i) % tones.length]);
  const fallback: Tone = { mid: pale, light: pale, deep: lerpColor(pale, ink, 0.3) };
  const tone = order.find(({ mid }) => contrastRatio(mid, body) >= 1.5) ?? fallback;
  const second = contrastingColor(tone.mid, [order[1 % order.length].mid, pale, ink], 1.4);
  return { body, tone, second };
}

// ── Sleeves ─────────────────────────────────────────────────────────────────

const square = (ctx: Ctx) => ctx.rect(-1, -1, 2, 2);

/** A printed sleeve on a square from -1 to 1. Its opening is on the right. */
function sleeve(piece: Piece, roll: number, size: number) {
  const { ctx, coverArt, ink } = piece;
  const px = piece.px * size;
  const art: Art = { ctx, px, ...inksFor(piece, again(roll, 5)), roll: again(roll, 31) };
  paint(ctx, art.ground, () => square(ctx));
  if (again(roll, 17) < coverArt) {
    clipped(ctx, () => square(ctx), () => pick(COVERS, again(roll, 3.7))(art));
    // Some sleeves keep a paper margin.
    if (again(roll, 43) < 0.36 && px > 14) stroke(ctx, art.ground, 0.17, () => ctx.rect(-0.94, -0.94, 1.88, 1.88));
  } else {
    // A plain shop sleeve with a round window onto the label.
    paint(ctx, art.a, () => {
      ctx.rect(-1, -1, 2, 0.24);
      ctx.rect(-1, 0.76, 2, 0.24);
    });
    if (px > 18) {
      stroke(ctx, art.a, 0.045, () => {
        ctx.moveTo(-1, -0.66);
        ctx.lineTo(1, -0.66);
        ctx.moveTo(-1, 0.66);
        ctx.lineTo(1, 0.66);
      });
    }
    const { body, tone, second } = vinylOf(piece, again(roll, 23), again(roll, 13));
    disc(ctx, body, 0, 0, 0.5);
    disc(ctx, tone.mid, 0, 0, 0.36);
    paint(ctx, second, () => ctx.arc(0, 0, 0.36, 0, Math.PI));
    disc(ctx, art.ground, 0, 0, 0.05);
    stroke(ctx, lerpColor(art.ground, ink, 0.3), 0.03, () => ctx.arc(0, 0, 0.5, 0, TAU));
  }
  // Spine, opening and a sheen across the print.
  ctx.save();
  ctx.globalAlpha = 0.2;
  paint(ctx, ink, () => {
    ctx.rect(-1, -1, 0.055, 2);
    ctx.rect(0.965, -1, 0.035, 2);
  });
  ctx.globalAlpha = 0.13;
  paint(ctx, piece.pale, () => {
    ctx.moveTo(-0.55, -1);
    ctx.lineTo(0.12, -1);
    ctx.lineTo(-1, 0.42);
    ctx.lineTo(-1, -0.44);
  });
  ctx.restore();
}

/** Keeps a sleeve apart from a ground of nearly the same colour. */
function sleeveEdge({ ctx, bg, pale, ink, px }: Piece, size: number) {
  stroke(ctx, lerpColor(bg === pale ? ink : pale, bg, 0.35), Math.max(0.014, 0.8 / (px * size)), () => square(ctx));
}

type Draw = (piece: Piece) => void;

const halfOut: Draw = (piece) => {
  const { ctx, rolls, turn, shade } = piece;
  const size = 0.62;
  const { body, tone, second } = vinylOf(piece, rolls[1], rolls[2]);
  const out = 0.5 + rolls[3] * 0.16;
  // The record slides out to the right or, turned by a quarter, upwards.
  const quarter = rolls[4] < 0.62 ? 0 : -Math.PI / 2;
  ctx.save();
  ctx.rotate(quarter);
  const here = { ...piece, turn: turn + quarter };
  shadow(here, 0.055, () => ctx.arc(out - 0.24, 0, 0.58, 0, TAU));
  placed(ctx, out - 0.24, 0, 0.58, 0, () => record({ ...here, px: piece.px * 0.58 }, body, tone, second, here.turn));
  shadow(here, 0.05, () => ctx.rect(-0.3 - size, -size, size * 2, size * 2));
  clipped(ctx, () => ctx.arc(out - 0.24, 0, 0.58, 0, TAU), () => {
    ctx.globalAlpha = 0.3;
    paint(ctx, shade, () => ctx.rect(-0.3 + size, -1, 0.05, 2));
  });
  // Turn the print back, so that a picture stands upright whichever way the record leaves.
  placed(ctx, -0.3, 0, size, -quarter, () => {
    sleeve(piece, rolls[5], size);
    sleeveEdge(piece, size);
  });
  ctx.restore();
};

const turntable: Draw = (piece) => {
  const { ctx, px, rolls, turn, tones, metal, ink, pale, bg } = piece;
  const tone = pick(tones, rolls[6]);
  const plinth = () => ctx.roundRect(-0.98, -0.76, 1.96, 1.52, 0.1);
  shadow(piece, 0.06, plinth);
  paint(ctx, tone.deep, () => ctx.roundRect(-0.98, -0.72, 1.96, 1.52, 0.1));
  paint(ctx, tone.mid, plinth);
  if (px > 24) stroke(ctx, tone.light, 0.018, () => ctx.roundRect(-0.93, -0.71, 1.86, 1.42, 0.07));
  const { body, tone: label, second } = vinylOf(piece, rolls[1], rolls[2]);
  const [x, y] = [-0.24, 0];
  disc(ctx, tone.deep, x + 0.012, y + 0.024, 0.66);
  disc(ctx, metal.mid, x, y, 0.65);
  if (px > 30) {
    ctx.fillStyle = metal.deep;
    for (let i = 0; i < 44; i++) {
      ctx.beginPath();
      ctx.arc(x + Math.cos((i / 44) * TAU) * 0.627, y + Math.sin((i / 44) * TAU) * 0.627, 0.011, 0, TAU);
      ctx.fill();
    }
  }
  placed(ctx, x, y, 0.6, 0, () => record({ ...piece, px: px * 0.6 }, body, label, second, turn));
  toneArm(piece, 0.72, -0.48, 0.02, 0.36);
  // Buttons and a slider.
  const knob = contrastingColor(tone.mid, [metal.light, pale, ink], 1.6);
  if (px > 18) {
    disc(ctx, tone.deep, -0.84, 0.62, 0.085);
    disc(ctx, knob, -0.84, 0.61, 0.066);
    stroke(ctx, tone.deep, 0.05, () => {
      ctx.moveTo(0.78, 0.18);
      ctx.lineTo(0.78, 0.58);
    });
    paint(ctx, knob, () => ctx.roundRect(0.715, 0.29 + rolls[7] * 0.14, 0.13, 0.075, 0.02));
    disc(ctx, contrastingColor(tone.mid, [pick(tones, rolls[8]).mid, knob, bg], 1.4), 0.56, 0.63, 0.032);
  }
};

/** The arm swings from its pivot to the needle on the record. */
function toneArm(piece: Piece, x: number, y: number, tipX: number, tipY: number) {
  const { ctx, px, metal, ink, shade, bg, vinyl } = piece;
  const bright = contrastRatio(metal.light, vinyl) >= 1.6 ? metal.light : contrastingColor(vinyl, [piece.pale, metal.deep], 1.6);
  const arm = () => {
    ctx.moveTo(x + (x - tipX) * 0.17, y - 0.2);
    ctx.lineTo(x, y);
    ctx.bezierCurveTo(x - 0.02, y + 0.42, tipX + 0.3, tipY - 0.2, tipX + 0.06, tipY - 0.05);
  };
  disc(ctx, metal.deep, x + 0.012, y + 0.025, 0.17);
  disc(ctx, metal.mid, x, y, 0.165);
  disc(ctx, metal.deep, x, y, 0.1);
  ctx.save();
  ctx.globalAlpha = 0.24;
  ctx.translate(0.025, 0.045);
  stroke(ctx, shade, 0.045, arm);
  ctx.restore();
  stroke(ctx, contrastRatio(bright, ink) > 2 ? ink : bg, Math.max(0.062, 2.6 / px), arm);
  stroke(ctx, bright, Math.max(0.04, 1.5 / px), arm);
  disc(ctx, bright, x, y, 0.055);
  const heading = Math.atan2(tipY - 0.05 - (tipY - 0.2), tipX + 0.06 - (tipX + 0.3));
  placed(ctx, tipX + 0.06, tipY - 0.05, 1, heading, () => {
    paint(ctx, contrastRatio(bright, ink) > 2 ? ink : bg, () => ctx.roundRect(-0.035, -0.065, 0.24, 0.13, 0.03));
    paint(ctx, piece.tones[0].mid === vinyl ? bright : contrastingColor(vinyl, [piece.tones[0].mid, bright], 1.8), () => ctx.roundRect(-0.015, -0.045, 0.2, 0.09, 0.02));
  });
  placed(ctx, x + (x - tipX) * 0.17, y - 0.2, 1, Math.atan2(0.2, -(x - tipX) * 0.17), () => paint(ctx, metal.deep, () => ctx.roundRect(-0.06, -0.06, 0.15, 0.12, 0.02)));
}

/** A big loose record with the needle down. */
const playing: Draw = (piece) => {
  const { ctx, px, rolls, turn } = piece;
  const { body, tone, second } = vinylOf(piece, rolls[1], rolls[2]);
  const outline = () => ctx.arc(-0.1, 0.06, 0.84, 0, TAU);
  shadow(piece, 0.055, outline);
  placed(ctx, -0.1, 0.06, 0.84, 0, () => record({ ...piece, px: px * 0.84 }, body, tone, second, turn));
  toneArm(piece, 0.76, -0.66, 0.12, 0.42);
};

const crate: Draw = (piece) => {
  const { ctx, px, rolls, turn, wood, ink, shade } = piece;
  const count = 6;
  shadow(piece, 0.05, () => ctx.rect(-0.9, 0.02, 1.8, 0.84));
  const { body, tone, second } = vinylOf(piece, rolls[1], rolls[2]);
  // Sleeves stand one behind the other; a record looks out of one of them.
  for (let i = count - 1; i >= 0; i--) {
    const roll = again(rolls[5] + i * 0.173, 1);
    const size = 0.66;
    const [x, y] = [(again(roll, 19) - 0.5) * 0.24, 0.17 - i * 0.084];
    const lean = (again(roll, 37) - 0.5) * 0.09;
    placed(ctx, x, y, 1, lean, () => {
      if (i === 2) placed(ctx, 0.06, -0.3, 0.57, 0, () => record({ ...piece, px: px * 0.57 }, body, tone, second, turn + lean));
      placed(ctx, 0, 0, size, 0, () => {
        ctx.save();
        ctx.globalAlpha = 0.2;
        paint(ctx, shade, () => ctx.rect(-1.03, -1.05, 2.08, 1));
        ctx.restore();
        sleeve(piece, roll, size);
        sleeveEdge(piece, size);
      });
    });
  }
  // Wooden slats.
  const slat = (y: number, tall: number) => {
    paint(ctx, wood.deep, () => ctx.rect(-0.9, y + 0.022, 1.8, tall));
    paint(ctx, wood.mid, () => ctx.rect(-0.9, y, 1.8, tall));
    if (px > 30) {
      stroke(ctx, wood.deep, 0.012, () => {
        for (const [from, to, dy] of [[-0.7, -0.1, 0.3], [0.05, 0.66, 0.36], [-0.5, 0.3, 0.7]]) {
          ctx.moveTo(from, y + tall * dy);
          ctx.quadraticCurveTo((from + to) / 2, y + tall * (dy + 0.12), to, y + tall * dy);
        }
      });
    }
  };
  paint(ctx, lerpColor(wood.deep, ink, 0.4), () => ctx.rect(-0.87, 0.14, 1.74, 0.7));
  slat(0.12, 0.25);
  slat(0.41, 0.2);
  slat(0.65, 0.2);
  for (const x of [-0.92, 0.78]) {
    paint(ctx, wood.light, () => ctx.rect(x, 0.09, 0.14, 0.79));
    if (px > 24) for (const y of [0.19, 0.5, 0.75]) disc(ctx, wood.deep, x + 0.07, y, 0.018);
  }
  paint(ctx, lerpColor(wood.deep, ink, 0.4), () => ctx.roundRect(-0.2, 0.185, 0.4, 0.105, 0.05));
};

const loose: Draw = (piece) => {
  const { ctx, rolls, turn } = piece;
  const { body, tone, second } = vinylOf(piece, rolls[1], rolls[2]);
  shadow(piece, 0.06, () => ctx.arc(0, 0, 0.98, 0, TAU));
  placed(ctx, 0, 0, 0.98, 0, () => record(piece, body, tone, second, turn, rolls[3] < 0.45));
};

const sleeveOnly: Draw = (piece) => {
  const { ctx, rolls } = piece;
  shadow(piece, 0.06, () => ctx.rect(-0.8, -0.8, 1.6, 1.6));
  placed(ctx, 0, 0, 0.8, 0, () => {
    sleeve(piece, rolls[5], 0.8);
    sleeveEdge(piece, 0.8);
  });
};

/** The three-armed adapter that fills the wide hole of a single. */
const adapter: Draw = (piece) => {
  const { ctx, bg, tones, rolls } = piece;
  const tone = pick(tones, rolls[6]);
  const shape = (color: string) => {
    stroke(ctx, color, 0.27, () => {
      for (let i = 0; i < 3; i++) {
        const turn = (i / 3) * TAU;
        ctx.moveTo(Math.cos(turn - 0.66) * 0.82, Math.sin(turn - 0.66) * 0.82);
        ctx.arc(0, 0, 0.82, turn - 0.66, turn + 0.66);
      }
    });
    stroke(ctx, color, 0.25, () => {
      for (let i = 0; i < 3; i++) {
        const turn = (i / 3) * TAU;
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(Math.cos(turn - 0.5) * 0.5, Math.sin(turn - 0.5) * 0.5, Math.cos(turn) * 0.8, Math.sin(turn) * 0.8);
      }
    });
    disc(ctx, color, 0, 0, 0.38);
  };
  ctx.save();
  ctx.translate(0.07 * Math.sin(piece.turn), 0.09 * Math.cos(piece.turn));
  shape(tone.deep);
  ctx.restore();
  shape(tone.mid);
  disc(ctx, bg, 0, 0, 0.15);
};

const note: Draw = ({ ctx, tones, rolls }) => {
  const { mid } = pick(tones, rolls[6]);
  const pair = rolls[1] < 0.5;
  const heads = pair ? [[-0.6, 0.62], [0.42, 0.42]] : [[-0.2, 0.62]];
  for (const [x, y] of heads) {
    paint(ctx, mid, () => ctx.ellipse(x, y, 0.33, 0.23, -0.4, 0, TAU));
    stroke(ctx, mid, 0.12, () => {
      ctx.moveTo(x + 0.27, y - 0.08);
      ctx.lineTo(x + 0.27, y - 1.3);
    });
  }
  if (pair) {
    paint(ctx, mid, () => {
      ctx.moveTo(-0.39, -0.74);
      ctx.lineTo(0.75, -0.96);
      ctx.lineTo(0.75, -0.62);
      ctx.lineTo(-0.39, -0.4);
    });
  } else {
    paint(ctx, mid, () => {
      ctx.moveTo(0.02, -0.72);
      ctx.bezierCurveTo(0.2, -0.36, 0.8, -0.34, 0.5, 0.22);
      ctx.bezierCurveTo(0.6, -0.16, 0.2, -0.16, 0.02, -0.26);
    });
  }
};

const HEROES: readonly Draw[] = [halfOut, turntable, halfOut, crate, halfOut, playing, halfOut, halfOut];
const SIDES: readonly Draw[] = [halfOut, loose, halfOut, sleeveOnly, loose, halfOut];
const BITS: readonly Draw[] = [adapter, loose, adapter];

// scheme-mode: semantic — sleeves and labels from fgColors, vinyl from the darkest colour, wood from the closest hue
export const vinylRecordCrate: PatternGenerator = {
  name: 'vinyl-record-crate',
  displayName: 'Vinyl Record Crate',
  description:
    'Vinyl records slide out of sleeves with small abstract posters for covers, beside turntables, a needle arm, wooden crates, three-armed adapters and notes. Grooves, labels and light wedges, retro music.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const recordSize = getParam(options, paramDefs, 'recordSize');
    const coverArt = getParam(options, paramDefs, 'coverArt');
    const shine = getParam(options, paramDefs, 'shine');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = withoutColor(visible.length ? visible : fgColors, bg);
    const strong = pool.filter((color) => rgbToHsl(...hexToRgb(color)).s >= 30 && contrastRatio(color, pale) >= 1.3);
    const vivid = strong.length ? strong : pool;
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const greyest = pool.reduce((best, color) => (chroma(color) < chroma(best) ? color : best));
    const tone = (mid: string): Tone => ({ mid, light: lerpColor(mid, pale, 0.5), deep: lerpColor(mid, ink, 0.42) });
    const distinct = [...new Set(pool)];
    const dyes = distinct.length < 3 ? distinct.flatMap((color) => [color, lerpColor(color, bg, 0.46), lerpColor(color, bg, 0.24)]) : distinct;
    const darkGround = contrastRatio(ink, bg) < 1.8;
    const steel = lerpColor(greyest, pale, 0.42);
    const shop: Shop = {
      ctx,
      bg,
      pale,
      ink,
      shade: darkGround ? '#000000' : ink,
      wood: tone(lerpColor(nearestHue(vivid, 32), pale, 0.24)),
      metal: { mid: steel, light: lerpColor(steel, pale, 0.6), deep: lerpColor(steel, ink, 0.45) },
      vinyl: darkGround ? lerpColor(bg, pale, 0.2) : lerpColor(ink, pale, 0.05),
      tones: dyes.map(tone),
      coverArt,
      shine,
    };

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.23 * recordSize, jitter: 0.08 },
        { radius: 0.13 * recordSize, jitter: 0.1 },
        { radius: 0.09 * recordSize, jitter: 0.14 },
        { radius: 0.046, jitter: 0.18, fill: 0.5 },
        { radius: 0.022, jitter: 0.2, fill: 0.6 },
      ],
    });
    for (const { x, y, r, rotation, tier, rand: random } of items.reverse()) {
      const rolls = Array.from({ length: 10 }, random);
      if (r < 3) continue;
      const draw = pick([HEROES, SIDES, SIDES, BITS, [note]][tier], rolls[0]);
      const swing = draw === crate ? 0.24 : draw === turntable ? 0.5 : draw === adapter || draw === loose ? TAU : 0.86;
      const turn = (rotation / TAU - 0.5) * swing;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(r, r);
      draw({ ...shop, px: r, turn, rolls });
      ctx.restore();
    }
  },
};
