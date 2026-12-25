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
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ballSize', label: 'Ball Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'looseEnds', label: 'Loose Ends', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'wrapDetail', label: 'Wrap Detail', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

/** One thing, about 1 in radius. */
interface Piece {
  ctx: Ctx;
  px: number;
  bg: string;
  pale: string;
  ink: string;
  shade: string;
  wood: Tone;
  tone: Tone;
  second: Tone;
  /** Strands per band. */
  strands: number;
  /** Whether the ply of the yarn shows. */
  twist: boolean;
  needles: boolean;
  style: number;
  rolls: number[];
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

/** Two soft shadows that fall the same way whatever the piece's own turn. */
function shadow({ ctx, shade }: Piece, turn: number, outline: () => void) {
  for (const [reach, alpha] of [[0.15, 0.1], [0.08, 0.15]]) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(reach * (0.5 * Math.cos(turn) + Math.sin(turn)), reach * (Math.cos(turn) - 0.5 * Math.sin(turn)));
    paint(ctx, shade, outline);
    ctx.restore();
  }
}

// ── Yarn balls ──────────────────────────────────────────────────────────────

/** A strand over the ball: lines spread in the middle and draw together at the ends, as on a globe. */
function wrap(ctx: Ctx, v: number) {
  ctx.moveTo(-1.02, v * 0.56);
  ctx.quadraticCurveTo(0, v * 1.44, 1.02, v * 0.56);
}

/** A band of parallel strands with its own shaded edge. */
function band(piece: Piece, tone: Tone, turn: number, from: number, to: number) {
  const { ctx, px, strands, twist } = piece;
  const count = Math.max(2, Math.round(((to - from) * strands) / 0.9));
  const pitch = (to - from) / count;
  ctx.save();
  ctx.rotate(turn);
  const edge = Math.max(0.03, 1 / px);
  paint(ctx, tone.deep, () => {
    ctx.moveTo(-1.02, (from - edge) * 0.56);
    ctx.quadraticCurveTo(0, (from - edge) * 1.44, 1.02, (from - edge) * 0.56);
    ctx.lineTo(1.02, (to + edge) * 0.56);
    ctx.quadraticCurveTo(0, (to + edge) * 1.44, -1.02, (to + edge) * 0.56);
  });
  const thick = Math.max(pitch - Math.max(0.028, 1 / px), pitch * 0.5);
  stroke(ctx, tone.mid, thick, () => {
    for (let i = 0; i < count; i++) wrap(ctx, from + (i + 0.5) * pitch);
  });
  if (pitch * px > 5) {
    ctx.save();
    ctx.globalAlpha = 0.75;
    if (twist && pitch * px > 9) {
      // The ply: short slanted ticks along each strand.
      stroke(ctx, tone.light, pitch * 0.13, () => {
        for (let i = 0; i < count; i++) {
          const v = from + (i + 0.5) * pitch;
          for (let x = -0.9; x < 0.92; x += pitch * 0.62) {
            const y = v * (0.56 + 0.44 * (1 - x * x));
            ctx.moveTo(x - pitch * 0.13, y + pitch * 0.2);
            ctx.lineTo(x + pitch * 0.13, y - pitch * 0.2);
          }
        }
      });
    } else {
      stroke(ctx, tone.light, pitch * 0.16, () => {
        for (let i = 0; i < count; i++) {
          const v = from + (i + 0.36) * pitch;
          const reach = 0.42 + 0.2 * Math.sin(i * 2.4);
          ctx.moveTo(-reach, v * (0.56 + 0.44 * (1 - reach * reach)));
          ctx.quadraticCurveTo(-0.05, v * 1.1, reach - 0.3, v * (0.56 + 0.44 * (1 - (reach - 0.3) ** 2)));
        }
      });
    }
    ctx.restore();
  }
  ctx.restore();
}

function needle(piece: Piece, x0: number, y0: number, x1: number, y1: number) {
  const { ctx, px, wood, second } = piece;
  const wide = Math.max(0.085, 2 / px);
  const length = Math.hypot(x1 - x0, y1 - y0);
  ctx.save();
  ctx.translate(x0, y0);
  ctx.rotate(Math.atan2(y1 - y0, x1 - x0));
  paint(ctx, wood.deep, () => {
    ctx.moveTo(0, -wide / 2);
    ctx.lineTo(length - 0.24, -wide / 2);
    ctx.lineTo(length, 0);
    ctx.lineTo(length - 0.24, wide / 2);
    ctx.lineTo(0, wide / 2);
  });
  paint(ctx, wood.mid, () => {
    ctx.moveTo(0, -wide / 2);
    ctx.lineTo(length - 0.24, -wide / 2);
    ctx.lineTo(length, 0);
    ctx.lineTo(0, wide * 0.16);
  });
  disc(ctx, second.deep, 0, 0.012, 0.135);
  disc(ctx, second.mid, -0.012, -0.012, 0.12);
  if (px > 40) disc(ctx, second.light, -0.045, -0.045, 0.034);
  ctx.restore();
}

type Draw = (piece: Piece, turn: number) => void;

const ball: Draw = (piece, turn) => {
  const { ctx, px, tone, second, style, rolls, needles, ink } = piece;
  const [a, b, c, d] = rolls;
  shadow(piece, turn, () => ctx.arc(0, 0, 1, 0, TAU));
  // A quarter of the balls change colour along the yarn.
  const other = style < 0.26 ? second : tone;
  const under = { mid: lerpColor(tone.mid, tone.deep, 0.22), light: tone.mid, deep: lerpColor(tone.deep, ink, 0.2) };
  const outline = () => ctx.arc(0, 0, 1, 0, TAU);
  disc(ctx, tone.deep, 0, 0, 1);
  clipped(ctx, outline, () => {
    band(piece, under, 0, -1.02, 1.02);
    band(piece, other, 1.05 + a * 0.3, -0.62 + b * 0.2, 0.3 + b * 0.2);
  });
  if (needles) {
    const spread = 0.34 + c * 0.14;
    ctx.save();
    ctx.rotate(-turn + (d - 0.5) * 0.7);
    needle(piece, -spread * 1.9, -1.62, spread * 1.3, 1.36);
    needle(piece, spread * 1.9, -1.62, -spread * 1.3, 1.36);
    ctx.restore();
  }
  clipped(ctx, outline, () => {
    band(piece, tone, 2.2 + c * 0.3, -0.34 + d * 0.1, 0.38 + d * 0.12);
    band(piece, style > 0.6 ? tone : other, 0.5 + a * 0.4, 0.52, 0.94);
    // Shade on the side away from the light.
    ctx.rotate(-turn);
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(0, 0, 1.1, 0, TAU);
    ctx.arc(-0.17, -0.2, 0.98, 0, TAU);
    ctx.fill('evenodd');
  });
  if (px < 12) return;
  ctx.save();
  ctx.rotate(-turn);
  ctx.globalAlpha = 0.5;
  stroke(ctx, piece.pale, 0.075, () => ctx.arc(0, 0, 0.8, Math.PI * 1.12, Math.PI * 1.36));
  ctx.restore();
};

/** A pulled skein: a plump bundle held by a paper label. */
const skein: Draw = (piece, turn) => {
  const { ctx, px, tone, second, strands, style, pale, ink } = piece;
  const outline = () => {
    ctx.moveTo(-1.16, 0);
    ctx.bezierCurveTo(-1.2, -0.62, -0.62, -0.66, 0, -0.5);
    ctx.bezierCurveTo(0.62, -0.66, 1.2, -0.62, 1.16, 0);
    ctx.bezierCurveTo(1.2, 0.62, 0.62, 0.66, 0, 0.5);
    ctx.bezierCurveTo(-0.62, 0.66, -1.2, 0.62, -1.16, 0);
  };
  shadow(piece, turn, outline);
  paint(ctx, tone.deep, outline);
  clipped(ctx, outline, () => {
    const count = Math.max(5, Math.round(strands * 1.25));
    const pitch = 1.24 / count;
    const strand = (i: number, shift = 0) => {
      const v = -0.62 + (i + 0.5 + shift) * pitch;
      const sway = 0.07 * Math.sin(i * 1.9);
      ctx.moveTo(-1.25, v * 0.5);
      ctx.bezierCurveTo(-0.95, v * 1.24 + sway, -0.5, v * 1.1 - sway, 0, v * 0.8);
      ctx.bezierCurveTo(0.5, v * 1.1 + sway, 0.95, v * 1.24 - sway, 1.25, v * 0.5);
    };
    stroke(ctx, tone.mid, Math.max(pitch - Math.max(0.03, 1 / px), pitch * 0.5), () => {
      for (let i = 0; i < count; i++) strand(i);
    });
    if (pitch * px > 5) {
      ctx.save();
      ctx.globalAlpha = 0.7;
      ctx.setLineDash(piece.twist ? [pitch * 0.4, pitch * 0.5] : [0.5, 0.36]);
      stroke(ctx, tone.light, pitch * 0.16, () => {
        for (let i = 0; i < count; i++) strand(i, -0.16);
      });
      ctx.restore();
    }
    ctx.globalAlpha = 0.18;
    paint(ctx, ink, () => {
      ctx.moveTo(-1.3, 0.16);
      ctx.bezierCurveTo(-0.6, 0.52, 0.6, 0.52, 1.3, 0.16);
      ctx.lineTo(1.3, 1);
      ctx.lineTo(-1.3, 1);
    });
  });
  // The label is plain paper with a stripe and a heart.
  const label = lerpColor(pale, second.mid, 0.1);
  const paper = () => {
    ctx.moveTo(-0.3, -0.565);
    ctx.quadraticCurveTo(0, -0.51, 0.3, -0.565);
    ctx.quadraticCurveTo(0.35, 0, 0.3, 0.565);
    ctx.quadraticCurveTo(0, 0.51, -0.3, 0.565);
    ctx.quadraticCurveTo(-0.25, 0, -0.3, -0.565);
  };
  paint(ctx, label, paper);
  clipped(ctx, paper, () => {
    paint(ctx, second.mid, () => {
      ctx.rect(-0.5, -0.41, 1, 0.12);
      ctx.rect(-0.5, 0.29, 1, 0.12);
    });
    ctx.globalAlpha = 0.14;
    paint(ctx, ink, () => ctx.rect(0.16, -1, 0.4, 2));
  });
  if (px < 14) return;
  const mark = contrastingColor(label, [tone.mid, second.mid, ink], 1.8);
  if (style < 0.5) {
    paint(ctx, mark, () => {
      ctx.moveTo(0, 0.16);
      ctx.bezierCurveTo(-0.26, -0.03, -0.14, -0.2, 0, -0.08);
      ctx.bezierCurveTo(0.14, -0.2, 0.26, -0.03, 0, 0.16);
    });
  } else {
    disc(ctx, mark, 0, 0, 0.13);
    stroke(ctx, label, 0.025, () => {
      ctx.moveTo(-0.11, -0.05);
      ctx.quadraticCurveTo(0, 0.05, 0.11, -0.05);
      ctx.moveTo(-0.11, 0.04);
      ctx.quadraticCurveTo(0, 0.12, 0.09, 0.05);
    });
  }
};

/** A hank twisted into a rope. */
const hank: Draw = (piece, turn) => {
  const { ctx, px, tone, second, strands, style, ink } = piece;
  const turns = 5;
  const lobe = (i: number) => {
    const x = -0.92 + (i / (turns - 1)) * 1.84;
    const size = i === 0 || i === turns - 1 ? 0.88 : 1;
    ctx.save();
    ctx.translate(x, 0);
    ctx.rotate(0.62);
    ctx.scale(size, size);
    return () => ctx.restore();
  };
  const outline = () => {
    for (let i = 0; i < turns; i++) {
      const x = -0.92 + (i / (turns - 1)) * 1.84;
      ctx.moveTo(x + 0.44, 0);
      ctx.ellipse(x, 0, 0.5, 0.34, 0.62, 0, TAU);
    }
  };
  shadow(piece, turn, outline);
  const count = Math.max(3, Math.round(strands * 0.62));
  const pitch = 0.68 / count;
  for (let i = 0; i < turns; i++) {
    const done = lobe(i);
    const color = style < 0.4 && i % 2 ? second : tone;
    const shape = () => ctx.ellipse(0, 0, 0.6, 0.35, 0, 0, TAU);
    paint(ctx, lerpColor(color.deep, ink, 0.15), shape);
    clipped(ctx, shape, () => {
      stroke(ctx, color.mid, Math.max(pitch - Math.max(0.03, 1 / px), pitch * 0.5), () => {
        for (let k = 0; k < count; k++) {
          const v = -0.34 + (k + 0.5) * pitch;
          ctx.moveTo(-0.62, v * 0.3 + 0.05);
          ctx.bezierCurveTo(-0.3, v * 1.35 - 0.05, 0.3, v * 1.35 + 0.05, 0.62, v * 0.3 - 0.05);
        }
      });
      if (pitch * px > 6) {
        ctx.globalAlpha = 0.65;
        stroke(ctx, color.light, pitch * 0.16, () => {
          for (let k = 0; k < count; k++) {
            const v = -0.34 + (k + 0.36) * pitch;
            ctx.moveTo(-0.3, v * 0.9);
            ctx.quadraticCurveTo(-0.05, v * 1.06, 0.18, v);
          }
        });
      }
    });
    done();
  }
};

/** Colourwork charts, one character per stitch. */
const CHARTS: readonly (readonly string[])[] = [
  ['.xx.xx.', 'xxxxxxx', 'xxxxxxx', '.xxxxx.', '..xxx..', '...x...'],
  ['...x...', '..xxx..', '.xx.xx.', 'xx...xx', '.xx.xx.', '..xxx..', '...x...'],
  ['x..x..x', '.x.x.x.', '..xxx..', 'xxxxxxx', '..xxx..', '.x.x.x.', 'x..x..x'],
  ['...x...', '..xxx..', '.xxxxx.', '..xxx..', '.xxxxx.', 'xxxxxxx', '...x...'],
];

/** A swatch on its needle. The yarn joins at (0.8, -0.5). */
const swatch: Draw = (piece, turn) => {
  const { ctx, px, tone, second, style, rolls, pale } = piece;
  const cols = 11;
  const rows = 11;
  const [w, h] = [1.62 / cols, 1.42 / rows];
  const contrast = contrastRatio(second.mid, tone.mid) >= 1.35 ? second.mid : pale;
  const chart = pick(CHARTS, rolls[1]);
  const left = (row: number) => -0.81 + 0.035 * Math.sin(row * 0.8 + rolls[0] * 6);
  const outline = () => {
    ctx.moveTo(left(0) - 0.02, -0.56);
    ctx.lineTo(left(0) + 1.64, -0.56);
    for (let row = 1; row <= rows; row++) ctx.lineTo(left(row) + 1.64, -0.56 + row * h);
    ctx.quadraticCurveTo(0, 0.93, left(rows) - 0.02, -0.56 + rows * h);
    for (let row = rows; row >= 1; row--) ctx.lineTo(left(row) - 0.02, -0.56 + row * h);
    ctx.closePath();
  };
  shadow(piece, turn, outline);
  paint(ctx, tone.deep, outline);
  const striped = style < 0.4;
  const colorAt = (row: number, col: number) => {
    if (row >= rows - 2) return second.mid === contrast ? second : { mid: contrast, light: pale, deep: tone.deep };
    const mark = { mid: contrast, light: contrast, deep: contrast };
    if (striped) return row % 4 >= 2 ? mark : tone;
    const line = chart[row - 1];
    return line?.[col - 2] === 'x' ? mark : tone;
  };
  const groups = new Map<string, [number, number][]>();
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const { mid } = colorAt(row, col);
      const list = groups.get(mid);
      const place: [number, number] = [left(row) + (col + 0.5) * w, -0.56 + (row + 0.5) * h + 0.02 * Math.sin((col / cols) * Math.PI) * (row / rows)];
      if (list) list.push(place);
      else groups.set(mid, [place]);
    }
  }
  for (const [color, list] of groups) {
    stroke(ctx, color, w * 0.43, () => {
      for (const [x, y] of list) {
        ctx.moveTo(x - w * 0.29, y - h * 0.52);
        ctx.lineTo(x - w * 0.09, y + h * 0.36);
        ctx.moveTo(x + w * 0.29, y - h * 0.52);
        ctx.lineTo(x + w * 0.09, y + h * 0.36);
      }
    });
  }
  // The needle carries a loop for every stitch.
  needle(piece, -1.24, -0.6, 1.2, -0.68);
  stroke(ctx, tone.deep, w * 0.62, () => {
    for (let col = 0; col < cols; col++) {
      const x = left(0) + (col + 0.5) * w;
      const y = -0.63 - (x + 0.02) * 0.033;
      ctx.moveTo(x - w * 0.06, y - 0.075);
      ctx.lineTo(x + w * 0.06, y + 0.09);
    }
  });
  stroke(ctx, tone.mid, w * 0.44, () => {
    for (let col = 0; col < cols; col++) {
      const x = left(0) + (col + 0.5) * w;
      const y = -0.63 - (x + 0.02) * 0.033;
      ctx.moveTo(x - w * 0.06, y - 0.075);
      ctx.lineTo(x + w * 0.06, y + 0.09);
    }
  });
  needle(piece, 1.34, 0.36, 0.5, -0.98);
};

const marker: Draw = ({ ctx, tone, px }) => {
  stroke(ctx, tone.deep, 0.34, () => ctx.arc(0.04, 0.07, 0.7, 0, TAU));
  stroke(ctx, tone.mid, 0.32, () => ctx.arc(0, 0, 0.7, 0, TAU));
  if (px > 9) stroke(ctx, tone.light, 0.1, () => ctx.arc(0, 0, 0.72, 3.5, 4.6));
};

const MIDDLES: readonly Draw[] = [ball, ball, ball, skein, ball, hank];

/** The places of the big things. Every other column drops by half a row. */
const PITCH = { x: 0.6, y: 0.56 };
/** A yarn starts at a ball and ends in a knitted piece this many places on. */
const CHAIN = 4;

function smoothPath(ctx: Ctx, points: readonly Point[]) {
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b] = [points[i], points[i + 1]];
    ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  const end = points[points.length - 1];
  ctx.lineTo(end.x, end.y);
}

// scheme-mode: semantic — yarn from fgColors, needles from the closest wood colour
export const yarnBallKnitting: PatternGenerator = {
  name: 'yarn-ball-knitting',
  displayName: 'Yarn Ball Knitting',
  description:
    'Plump balls and skeins of wool with crossing wraps and knitting needles stuck in, linked by yarn that wanders, loops and turns into small knitted swatches. Cosy craft, crochet and winter knitwear.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const looseEnds = getParam(options, paramDefs, 'looseEnds');
    const wrapDetail = getParam(options, paramDefs, 'wrapDetail');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = withoutColor(visible.length ? visible : fgColors, bg);
    const strong = pool.filter((color) => rgbToHsl(...hexToRgb(color)).s >= 30 && contrastRatio(color, pale) >= 1.3);
    const vivid = strong.length ? strong : pool;
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.17) : color;
      return { mid, light: lerpColor(mid, pale, 0.5), deep: lerpColor(mid, ink, dark ? 0.62 : 0.4) };
    };
    const distinct = [...new Set(pool)];
    const dyes = distinct.length < 3 ? distinct.flatMap((color) => [color, lerpColor(color, bg, 0.44), lerpColor(color, bg, 0.22)]) : distinct;
    const tones = dyes.map(tone);
    const wood = tone(lerpColor(nearestHue(vivid, 34), pale, 0.36));

    const unit = Math.min(width, height) / granularity;
    const places = forkPlaces(rand);
    const start = places(0)();
    const spin = Math.floor(start * 97);
    const thick = 0.02 * unit;

    interface Hero {
      x: number;
      y: number;
      r: number;
      turn: number;
      link: number;
      chain: number;
      draw: Draw;
      piece: Piece;
    }
    const pieceOf = (r: number, color: number, rolls: number[]): Piece => {
      const base = tones[wrapIndex(color, tones.length)];
      const others = tones.filter((candidate) => contrastRatio(candidate.mid, base.mid) >= 1.3);
      return {
        ctx,
        px: r,
        bg,
        pale,
        ink,
        shade: contrastRatio(ink, bg) < 1.25 ? '#000000' : ink,
        wood,
        tone: base,
        second: others.length ? pick(others, rolls[4]) : { mid: base.light, light: pale, deep: base.deep },
        strands: Math.max(3, Math.min(Math.round(2.2 + wrapDetail * 7.6), Math.floor((r * 0.9) / 2.7))),
        twist: wrapDetail > 0.45,
        needles: false,
        style: rolls[5],
        rolls,
      };
    };
    const [halfCols, halfRows] = [Math.ceil(width / 2 / unit / PITCH.x) + 2, Math.ceil(height / 2 / unit / PITCH.y) + 2];
    const heroes = new Map<string, Hero>();
    for (let col = -halfCols; col <= halfCols; col++) {
      for (let row = -halfRows; row <= halfRows; row++) {
        const roll = places(1, col, row);
        const rolls = Array.from({ length: 10 }, () => roll());
        const step = col + Math.floor(places(3, row)() * CHAIN);
        const link = wrapIndex(step, CHAIN);
        const chain = Math.floor(step / CHAIN);
        // The knitted piece is worked in the yarn of the ball that starts the chain.
        const yarn = chain * 3 + row * 2 + spin;
        const draw = link === 0 ? ball : link === CHAIN - 1 ? swatch : pick([ball, skein, ball, hank], rolls[6]);
        const scale = draw === swatch ? 0.19 : draw === ball ? 0.165 + rolls[2] * 0.03 : 0.165;
        const r = scale * ballSize * unit;
        const color = link === 0 || link === CHAIN - 1 ? yarn : yarn + 1 + Math.floor(rolls[3] * Math.max(1, tones.length - 1));
        heroes.set(`${col},${row}`, {
          x: width / 2 + (col + 0.5 + (rolls[0] - 0.5) * 0.24) * PITCH.x * unit,
          y: height / 2 + (row + (col & 1 ? 0.75 : 0.25) + (rolls[1] - 0.5) * 0.2) * PITCH.y * unit,
          r,
          turn: draw === ball ? rolls[7] * TAU : (rolls[7] - 0.5) * (draw === swatch ? 0.5 : 1.3),
          link,
          chain: yarn,
          draw,
          piece: { ...pieceOf(r, color, rolls), needles: draw === ball && (link === 0 || rolls[8] < 0.3) },
        });
      }
    }

    const lay = (points: readonly Point[], { mid, deep, light }: Tone, size = 1) => {
      const wide = Math.max(thick * size, 1.6);
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.translate(wide * 0.3, wide * 0.55);
      stroke(ctx, contrastRatio(ink, bg) < 1.25 ? '#000000' : ink, wide * 1.1, () => smoothPath(ctx, points));
      ctx.restore();
      stroke(ctx, deep, wide * 1.24, () => smoothPath(ctx, points));
      stroke(ctx, mid, wide * 0.94, () => smoothPath(ctx, points));
      if (wide < 5) return;
      // The ply runs slanted across the yarn, like the turns of a rope.
      ctx.save();
      ctx.globalAlpha = 0.62;
      stroke(ctx, light, wide * 0.13, () => {
        let left = wide * 0.4;
        for (let i = 1; i < points.length; i++) {
          const [from, to] = [points[i - 1], points[i]];
          const length = Math.hypot(to.x - from.x, to.y - from.y);
          if (length === 0) continue;
          const [tx, ty] = [(to.x - from.x) / length, (to.y - from.y) / length];
          for (; left < length; left += wide * 0.62) {
            const [x, y] = [from.x + tx * left, from.y + ty * left];
            const [along, across] = [wide * 0.3, wide * 0.3];
            ctx.moveTo(x - tx * along - ty * across, y - ty * along + tx * across);
            ctx.lineTo(x + tx * along + ty * across, y + ty * along - tx * across);
          }
          left -= length;
        }
      });
      ctx.restore();
    };

    const outside = (x: number, y: number, r: number) => x < -r || x > width + r || y < -r || y > height + r;
    const local = ({ x, y, r, turn }: Hero, u: number, v: number): Point => ({
      x: x + (u * Math.cos(turn) - v * Math.sin(turn)) * r,
      y: y + (u * Math.sin(turn) + v * Math.cos(turn)) * r,
    });
    for (let row = -halfRows; row <= halfRows; row++) {
      for (let col = -halfCols; col < halfCols; col++) {
        const from = heroes.get(`${col},${row}`);
        const to = heroes.get(`${col + 1},${row}`);
        if (!from || !to || from.link === CHAIN - 1) continue;
        if (outside((from.x + to.x) / 2, (from.y + to.y) / 2, 0.7 * unit)) continue;
        const roll = places(2, col, row);
        const [side, size, where, sway] = [roll(), roll(), roll(), roll()];
        const a = from.link === 0 ? { x: from.x + from.r * 0.5, y: from.y + from.r * 0.8 } : { x: from.x + from.r * 0.4, y: from.y };
        const b = to.draw === swatch ? local(to, 0.82, -0.46) : { x: to.x - to.r * 0.3, y: to.y };
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const far = Math.hypot(dx, dy);
        const [nx, ny] = [-dy / far, dx / far];
        const sign = side < 0.5 ? -1 : 1;
        const ring = (0.02 + looseEnds * (0.05 + size * 0.04)) * unit;
        const middle = 0.36 + where * 0.2;
        const points: Point[] = [];
        const steps = 52;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const around = Math.max(0, Math.min(1, (t - middle + 0.2) / 0.4)) * TAU;
          const bow = Math.sin(t * Math.PI) * unit * (0.05 + sway * 0.05) * sign + Math.sin(t * TAU) * unit * 0.07 * looseEnds;
          const [p, q] = [Math.sin(around) * ring, (1 - Math.cos(around)) * ring * sign];
          points.push({ x: a.x + dx * t + nx * (bow + q) + (dx / far) * p, y: a.y + dy * t + ny * (bow + q) + (dy / far) * p });
        }
        lay(points, tones[wrapIndex(from.chain, tones.length)]);
      }
    }

    const near = (x: number, y: number): Hero[] => {
      const col = Math.floor((x - width / 2) / unit / PITCH.x);
      const row = Math.floor((y - height / 2) / unit / PITCH.y);
      return [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => heroes.get(`${col + dx},${row + dy}`) ?? []));
    };
    const reachOf = ({ draw, r, piece }: Hero) => r * (draw === ball ? (piece.needles ? 1.22 : 1.06) : 1.26);
    const small = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.02,
      tiers: [
        { radius: 0.082, jitter: 0.16 },
        { radius: 0.046, jitter: 0.18 },
        { radius: 0.019, jitter: 0.2, fill: 0.3 },
      ],
      accept: (x, y, r) => near(x, y).every((hero) => Math.hypot(hero.x - x, hero.y - y) > reachOf(hero) + r),
    }).filter((item) => item.r > 3.5);

    const things = small.map((item) => {
      const rolls = Array.from({ length: 10 }, item.rand);
      const draw = item.tier === 0 ? pick(MIDDLES, rolls[6]) : item.tier === 1 ? ball : marker;
      return { ...item, rolls, draw, piece: pieceOf(item.r, Math.floor(rolls[3] * tones.length), rolls) };
    });
    // Loose ends of the small balls curl over the table.
    for (const { x, y, r, tier, rolls, draw, piece } of things) {
      if (tier > 1 || draw !== ball || rolls[8] > looseEnds) continue;
      const sign = rolls[0] < 0.5 ? -1 : 1;
      let heading = rolls[9] * TAU;
      let [px, py] = [x + Math.cos(heading) * r * 0.9, y + Math.sin(heading) * r * 0.9];
      heading += sign * 1.1;
      const points: Point[] = [{ x: px, y: py }];
      const length = Math.round(18 + looseEnds * 16);
      for (let i = 0; i < length; i++) {
        const t = i / length;
        heading += sign * (t < 0.45 ? -Math.sin(t * 9) * 0.22 : 0.14 + (t - 0.45) * 1.1);
        px += Math.cos(heading) * unit * 0.0165 * (1.2 - t * 0.55);
        py += Math.sin(heading) * unit * 0.0165 * (1.2 - t * 0.55);
        points.push({ x: px, y: py });
      }
      lay(points, piece.tone, 0.78);
    }

    const drawAt = (x: number, y: number, r: number, turn: number, draw: Draw, piece: Piece) => {
      if (outside(x, y, r * 1.9)) return;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(r, r);
      draw(piece, turn);
      ctx.restore();
    };
    for (const { x, y, r, rotation, draw, piece } of things) drawAt(x, y, r, draw === ball ? rotation : rotation * 0.2 - 0.6, draw, piece);
    for (const { x, y, r, turn, draw, piece } of heroes.values()) drawAt(x, y, r, turn, draw, piece);
  },
};
