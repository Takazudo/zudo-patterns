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
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dollSize', label: 'Doll Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'familySize', label: 'Dolls per Family', min: 3, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'ornament', label: 'Painted Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

/** Half widths of the turned shape at the belly, the neck and the head. */
interface Build {
  belly: number;
  neck: number;
  head: number;
}

interface Workshop {
  ctx: Ctx;
  bg: string;
  pale: string;
  ink: string;
  wood: Tone;
  leaf: string;
  red: string;
  ornament: number;
}

interface Family extends Workshop {
  main: Tone;
  second: Tone;
  /** Colours that show on the pale apron. */
  petal: string;
  heart: string;
  apron: string;
  skin: string;
  hair: string;
  build: Build;
  motif: Motif;
  spot: number;
  hem: number;
  theme: Theme;
}

/** One doll stands on (0, 0) and is 1 high; up is negative. */
interface Doll extends Family {
  /** Height in pixels. */
  px: number;
  /** 1 for the tallest doll of a family, falling to 0 for the smallest. */
  rank: number;
}

type Motif = (doll: Pick<Doll, 'ctx' | 'px' | 'petal' | 'heart' | 'leaf' | 'apron'>) => void;
type Theme = { wide?: Partial<Build>; scale?: number; ears?: (doll: Doll) => void; paint: (doll: Doll) => void };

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

function at(ctx: Ctx, x: number, y: number, size: number, turn: number, draw: () => void) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  draw();
  ctx.restore();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  paint(ctx, color, () => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
}

/** Draw something on both sides of the doll. */
function mirrored(ctx: Ctx, draw: () => void) {
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(side, 1);
    draw();
    ctx.restore();
  }
}

// ── Painted motifs, about 1 in radius ───────────────────────────────────────

function leafPair(ctx: Ctx, color: string, y: number, reach: number) {
  mirrored(ctx, () =>
    paint(ctx, color, () => {
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(reach * 0.3, y - reach * 0.52, reach * 0.8, y - reach * 0.5, reach, y - reach * 0.34);
      ctx.bezierCurveTo(reach * 0.8, y + reach * 0.12, reach * 0.36, y + reach * 0.22, 0, y);
    }),
  );
}

const daisy: Motif = ({ ctx, petal, heart, leaf }) => {
  leafPair(ctx, leaf, 0.72, 0.98);
  leafPair(ctx, leaf, -0.42, 0.86);
  ctx.fillStyle = petal;
  for (let i = 0; i < 7; i++) {
    const turn = (i / 7) * TAU - Math.PI / 2;
    ctx.beginPath();
    ctx.ellipse(Math.cos(turn) * 0.42, Math.sin(turn) * 0.42, 0.34, 0.215, turn, 0, TAU);
    ctx.fill();
  }
  disc(ctx, heart, 0, 0, 0.22);
};

const tulip: Motif = ({ ctx, petal, heart, leaf }) => {
  stroke(ctx, leaf, 0.13, () => {
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 0.98);
  });
  leafPair(ctx, leaf, 0.86, 0.92);
  paint(ctx, petal, () => {
    ctx.moveTo(0, 0.32);
    ctx.bezierCurveTo(-0.62, 0.32, -0.66, -0.3, -0.52, -0.9);
    ctx.quadraticCurveTo(-0.34, -0.72, -0.24, -0.48);
    ctx.quadraticCurveTo(-0.14, -0.86, 0, -1);
    ctx.quadraticCurveTo(0.14, -0.86, 0.24, -0.48);
    ctx.quadraticCurveTo(0.34, -0.72, 0.52, -0.9);
    ctx.bezierCurveTo(0.66, -0.3, 0.62, 0.32, 0, 0.32);
  });
  paint(ctx, heart, () => {
    ctx.moveTo(0, 0.2);
    ctx.quadraticCurveTo(-0.24, -0.1, 0, -0.5);
    ctx.quadraticCurveTo(0.24, -0.1, 0, 0.2);
  });
};

const rose: Motif = ({ ctx, petal, heart, leaf, apron }) => {
  leafPair(ctx, leaf, 0.52, 1.06);
  leafPair(ctx, leaf, -0.2, 1.02);
  disc(ctx, petal, 0, 0, 0.66);
  stroke(ctx, apron, 0.085, () => {
    ctx.arc(0.02, 0.06, 0.42, 0.3, 2.9);
    ctx.moveTo(-0.28, -0.3);
    ctx.arc(0, 0, 0.42, 3.93, 5.6);
  });
  disc(ctx, heart, 0, -0.03, 0.2);
};

const berries: Motif = ({ ctx, petal, heart, leaf }) => {
  stroke(ctx, leaf, 0.1, () => {
    for (const x of [-0.5, 0, 0.5]) {
      ctx.moveTo(0, -0.72);
      ctx.quadraticCurveTo(x * 0.9, -0.4, x, 0.14);
    }
  });
  leafPair(ctx, leaf, -0.6, 0.98);
  for (const [x, y] of [[-0.52, 0.26], [0.52, 0.26], [0, 0.56]]) {
    disc(ctx, petal, x, y, 0.34);
    disc(ctx, heart, x - 0.1, y - 0.1, 0.085);
  }
};

function heartPath(ctx: Ctx) {
  ctx.moveTo(0, 0.86);
  ctx.bezierCurveTo(-1.16, 0.06, -0.82, -0.86, -0.3, -0.76);
  ctx.quadraticCurveTo(-0.06, -0.7, 0, -0.4);
  ctx.quadraticCurveTo(0.06, -0.7, 0.3, -0.76);
  ctx.bezierCurveTo(0.82, -0.86, 1.16, 0.06, 0, 0.86);
}

const sweetheart: Motif = ({ ctx, petal, heart, leaf, px }) => {
  leafPair(ctx, leaf, 0.86, 0.94);
  paint(ctx, petal, () => heartPath(ctx));
  if (px > 90) {
    at(ctx, 0, 0, 0.5, 0, () => stroke(ctx, heart, 0.17, () => heartPath(ctx)));
  }
};

const bird: Motif = ({ ctx, petal, heart, leaf, apron }) => {
  stroke(ctx, leaf, 0.1, () => {
    ctx.moveTo(-0.9, 0.84);
    ctx.quadraticCurveTo(0, 0.6, 0.9, 0.86);
  });
  leafPair(ctx, leaf, 0.76, 0.6);
  paint(ctx, petal, () => {
    ctx.moveTo(-0.98, -0.1);
    ctx.lineTo(-0.72, -0.12);
    ctx.bezierCurveTo(-0.7, -0.6, -0.14, -0.66, 0, -0.24);
    ctx.quadraticCurveTo(0.42, -0.02, 0.98, -0.5);
    ctx.quadraticCurveTo(1.02, 0.08, 0.6, 0.34);
    ctx.bezierCurveTo(0.2, 0.74, -0.6, 0.66, -0.7, 0.02);
    ctx.closePath();
  });
  paint(ctx, heart, () => {
    ctx.moveTo(-0.14, 0.06);
    ctx.quadraticCurveTo(0.2, 0, 0.5, 0.14);
    ctx.quadraticCurveTo(0.16, 0.56, -0.14, 0.06);
  });
  disc(ctx, apron, -0.44, -0.2, 0.075);
};

const fish: Motif = ({ ctx, petal, heart, apron }) => {
  paint(ctx, petal, () => {
    ctx.moveTo(-0.92, 0);
    ctx.bezierCurveTo(-0.5, -0.58, 0.18, -0.5, 0.48, -0.08);
    ctx.lineTo(0.98, -0.44);
    ctx.quadraticCurveTo(0.8, 0, 0.98, 0.44);
    ctx.lineTo(0.48, 0.08);
    ctx.bezierCurveTo(0.18, 0.5, -0.5, 0.58, -0.92, 0);
  });
  stroke(ctx, heart, 0.09, () => {
    for (const x of [-0.3, -0.04, 0.2]) {
      ctx.moveTo(x, -0.2);
      ctx.quadraticCurveTo(x + 0.16, 0, x, 0.2);
    }
  });
  disc(ctx, apron, -0.58, -0.08, 0.08);
};

const pot: Motif = ({ ctx, petal, heart, leaf }) => {
  paint(ctx, petal, () => {
    ctx.moveTo(-0.46, -0.44);
    ctx.bezierCurveTo(-0.98, -0.16, -0.86, 0.72, -0.46, 0.8);
    ctx.lineTo(0.46, 0.8);
    ctx.bezierCurveTo(0.86, 0.72, 0.98, -0.16, 0.46, -0.44);
  });
  paint(ctx, heart, () => {
    ctx.moveTo(-0.6, -0.72);
    ctx.lineTo(0.6, -0.72);
    ctx.lineTo(0.56, -0.38);
    ctx.quadraticCurveTo(0.44, -0.3, 0.4, 0.02);
    ctx.quadraticCurveTo(0.28, 0.22, 0.18, -0.02);
    ctx.quadraticCurveTo(0.1, -0.3, 0, -0.3);
    ctx.quadraticCurveTo(-0.3, -0.3, -0.56, -0.38);
  });
  stroke(ctx, leaf, 0.12, () => {
    ctx.moveTo(-0.34, 0.42);
    ctx.lineTo(0.34, 0.42);
  });
};

const PEOPLE_MOTIFS = [daisy, tulip, rose, berries, bird, sweetheart];

// ── The turned doll ─────────────────────────────────────────────────────────

/** Where the two halves of a doll meet. */
const SEAM = -0.375;

function silhouette({ ctx, build: { belly, neck, head } }: Pick<Family, 'ctx' | 'build'>) {
  ctx.moveTo(-0.2, 0);
  ctx.bezierCurveTo(-0.235, -0.05, -belly, -0.17, -belly, -0.3);
  ctx.bezierCurveTo(-belly, -0.45, -neck, -0.49, -neck, -0.615);
  ctx.bezierCurveTo(-neck, -0.68, -head, -0.7, -head, -0.795);
  ctx.bezierCurveTo(-head, -0.92, -0.115, -1, 0, -1);
  ctx.bezierCurveTo(0.115, -1, head, -0.92, head, -0.795);
  ctx.bezierCurveTo(head, -0.7, neck, -0.68, neck, -0.615);
  ctx.bezierCurveTo(neck, -0.49, belly, -0.45, belly, -0.3);
  ctx.bezierCurveTo(belly, -0.17, 0.235, -0.05, 0.2, 0);
  ctx.quadraticCurveTo(0, 0.045, -0.2, 0);
}

/** A line around the body: lower in the middle, as the doll is seen from slightly above. */
function hoop(ctx: Ctx, y: number, sag = 0.045) {
  ctx.moveTo(-0.32, y);
  ctx.quadraticCurveTo(0, y + sag * 2, 0.32, y);
}

function belt(ctx: Ctx, top: number, bottom: number, sag = 0.045) {
  ctx.moveTo(-0.32, top);
  ctx.quadraticCurveTo(0, top + sag * 2, 0.32, top);
  ctx.lineTo(0.32, bottom);
  ctx.quadraticCurveTo(0, bottom + sag * 2, -0.32, bottom);
  ctx.closePath();
}

/** Height of a hoop at one side position. */
const sagAt = (y: number, x: number, sag = 0.045) => y + sag * (1 - (x / 0.32) ** 2);

function hemBand(doll: Doll, color: string, mark: string) {
  const { ctx, hem, px, rank, ornament } = doll;
  paint(ctx, color, () => belt(ctx, -0.085, 0.1));
  if (px < 60 || rank < 0.2 || ornament < 0.35) return;
  if (hem < 0.34) {
    for (let i = -4; i <= 4; i++) disc(ctx, mark, i * 0.056, sagAt(-0.052, i * 0.056), 0.0145);
  } else if (hem < 0.67) {
    stroke(ctx, mark, 0.014, () => {
      for (let i = -6; i <= 6; i++) ctx.lineTo(i * 0.042, sagAt(i % 2 ? -0.068 : -0.036, i * 0.042));
    });
  } else {
    paint(ctx, mark, () => {
      for (let i = -4; i <= 4; i++) {
        const x = i * 0.056;
        ctx.moveTo(x + 0.027, sagAt(-0.088, x));
        ctx.arc(x, sagAt(-0.088, x), 0.027, 0, Math.PI);
      }
    });
  }
}

function eyes(doll: Doll, x: number, y: number, color: string, size = 1) {
  const { ctx, px, rank } = doll;
  if (px < 26) return;
  const lashes = rank > 0.45 && px > 70;
  mirrored(ctx, () => {
    if (lashes) {
      stroke(ctx, color, 0.011, () => ctx.arc(x, y + 0.012, 0.03 * size, Math.PI * 1.08, Math.PI * 1.92));
      disc(ctx, color, x, y + 0.006, 0.0165 * size, 0.02 * size);
    } else disc(ctx, color, x, y, 0.0185 * size);
  });
}

function smile(doll: Doll, y: number, color: string, half = 0.03) {
  const { ctx, px } = doll;
  if (px < 34) return;
  stroke(ctx, color, Math.max(0.013, 0.9 / px), () => {
    ctx.moveTo(-half, y);
    ctx.quadraticCurveTo(0, y + half, half, y);
  });
}

function blush(doll: Doll, x: number, y: number, base: string, r = 0.027) {
  if (doll.px < 40) return;
  mirrored(doll.ctx, () => disc(doll.ctx, lerpColor(base, doll.red, 0.42), x, y, r));
}

/** The pale panel on the front, with the family's motif. */
function apron(doll: Doll, middle = -0.285, half = 0.165, reach = 0.2) {
  const { ctx, px, rank, ornament, motif, second } = doll;
  if (px < 30) return;
  const trimmed = rank > 0.2 && ornament > 0.3 && px > 70;
  if (trimmed) {
    ctx.fillStyle = second.mid;
    const count = 20;
    for (let i = 0; i < count; i++) {
      const turn = (i / count) * TAU;
      ctx.beginPath();
      ctx.arc(Math.cos(turn) * half, middle + Math.sin(turn) * reach, 0.032, 0, TAU);
      ctx.fill();
    }
  }
  disc(ctx, doll.apron, 0, middle, half + 0.003, reach + 0.003);
  const size = rank > 0.2 ? 0.128 : 0.112;
  if (rank > 0.62 && ornament > 0.55 && px > 100) {
    at(ctx, 0, middle, size * 0.94, 0, () => motif(doll));
    ctx.fillStyle = doll.petal;
    for (const [x, y] of [[0, -0.158], [-0.105, -0.108], [0.105, -0.108], [0, 0.16], [-0.1, 0.116], [0.1, 0.116]]) {
      ctx.beginPath();
      ctx.arc(x, middle + y, 0.0125, 0, TAU);
      ctx.fill();
    }
  } else at(ctx, 0, middle, size, 0, () => motif(doll));
}

/** Small flowers on the dress, beside the apron. */
function sprinkle(doll: Doll, color: string, heart: string) {
  const { ctx, px, rank, ornament, spot } = doll;
  if (rank < 0.4 || px < 90 || ornament < 0.45) return;
  mirrored(ctx, () => {
    for (const [x, y, r] of [[0.236, -0.36, 0.03], [0.222, -0.19, 0.03]]) {
      if (spot < 0.4) disc(ctx, color, x, y, r * 0.6);
      else {
        ctx.fillStyle = color;
        for (let i = 0; i < 5; i++) {
          const turn = (i / 5) * TAU;
          ctx.beginPath();
          ctx.arc(x + Math.cos(turn) * r * 0.62, y + Math.sin(turn) * r * 0.62, r * 0.46, 0, TAU);
          ctx.fill();
        }
        disc(ctx, heart, x, y, r * 0.4);
      }
    }
  });
}

/** Light on the left, shade on the right. */
function volume(doll: Doll) {
  const { ctx, ink, pale, px } = doll;
  ctx.save();
  ctx.globalAlpha = 0.17;
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.rect(-0.5, -1.4, 1, 1.6);
  ctx.save();
  ctx.translate(-0.052, -0.004);
  silhouette(doll);
  ctx.restore();
  ctx.fill('evenodd');
  ctx.restore();
  if (px < 36) return;
  ctx.save();
  ctx.globalAlpha = 0.5;
  const { belly, head } = doll.build;
  stroke(ctx, pale, 0.022, () => {
    ctx.moveTo(-belly + 0.032, -0.33);
    ctx.quadraticCurveTo(-belly + 0.03, -0.22, -belly + 0.062, -0.14);
    ctx.moveTo(-head + 0.032, -0.83);
    ctx.quadraticCurveTo(-head + 0.045, -0.91, -head + 0.1, -0.945);
  });
  ctx.restore();
}

type Part = 'whole' | 'top' | 'bottom';

function drawDoll(doll: Doll, part: Part = 'whole') {
  const { ctx, theme, px, bg, main, ink } = doll;
  const gap = Math.max(0.026, 2.4 / px);
  ctx.save();
  if (part !== 'whole') {
    const r = doll.build.belly;
    ctx.beginPath();
    const far = part === 'top' ? -2 : 1;
    ctx.moveTo(-1, far);
    ctx.lineTo(-1, SEAM);
    ctx.lineTo(-r, SEAM);
    ctx.ellipse(0, SEAM, r, r * 0.16, 0, Math.PI, 0, part === 'bottom');
    ctx.lineTo(1, SEAM);
    ctx.lineTo(1, far);
    ctx.clip();
  }
  stroke(ctx, bg, gap * 2, () => silhouette(doll));
  if (part !== 'bottom') theme.ears?.(doll);
  paint(ctx, main.mid, () => silhouette(doll));
  ctx.save();
  ctx.beginPath();
  silhouette(doll);
  ctx.clip();
  theme.paint(doll);
  if (part === 'whole' && px > 44) {
    ctx.globalAlpha = 0.42;
    stroke(ctx, ink, Math.max(0.007, 0.8 / px), () => hoop(ctx, SEAM));
    ctx.globalAlpha = 1;
  }
  volume(doll);
  ctx.restore();
  ctx.restore();
}

// ── People ──────────────────────────────────────────────────────────────────

const FACE = -0.795;

function face(doll: Doll, features = true) {
  const { ctx, skin, hair, ink, red, px } = doll;
  disc(ctx, skin, 0, FACE, 0.142, 0.146);
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, FACE, 0.143, 0.147, 0, 0, TAU);
  ctx.clip();
  mirrored(ctx, () =>
    paint(ctx, hair, () => {
      ctx.moveTo(-0.006, FACE - 0.16);
      ctx.lineTo(-0.006, FACE - 0.105);
      ctx.bezierCurveTo(0.05, FACE - 0.05, 0.1, FACE - 0.07, 0.125, FACE + 0.05);
      ctx.lineTo(0.2, FACE + 0.05);
      ctx.lineTo(0.2, FACE - 0.16);
    }),
  );
  ctx.restore();
  if (!features) return;
  const dark = contrastingColor(skin, [ink, hair, doll.bg], 1.9);
  blush(doll, 0.083, FACE + 0.052, skin);
  eyes(doll, 0.052, FACE + 0.006, dark);
  smile(doll, FACE + 0.07, px > 60 ? contrastingColor(skin, [red, dark], 1.35) : dark);
}

function scarfGirl(doll: Doll) {
  const { ctx, second, main, px, rank, ornament, spot, heart, apron: cloth } = doll;
  const edge = () => {
    ctx.moveTo(0.4, -0.45);
    ctx.bezierCurveTo(0.2, -0.485, 0.08, -0.53, 0, -0.625);
    ctx.bezierCurveTo(-0.08, -0.53, -0.2, -0.485, -0.4, -0.45);
  };
  hemBand(doll, second.mid, cloth);
  sprinkle(doll, main.light, heart);
  apron(doll);
  paint(ctx, second.mid, () => {
    edge();
    ctx.lineTo(-0.4, -1.1);
    ctx.lineTo(0.4, -1.1);
  });
  if (px > 44) stroke(ctx, main.light, 0.02, edge);
  if (rank > 0.3 && px > 80 && ornament > 0.4) {
    ctx.fillStyle = second.light;
    for (const [x, y] of [[0, -0.968], [0.085, -0.95], [-0.085, -0.95], [0.155, -0.885], [-0.155, -0.885], [0.178, -0.79], [-0.178, -0.79], [0.165, -0.69], [-0.165, -0.69], [0.115, -0.6], [-0.115, -0.6], [0.175, -0.545], [-0.175, -0.545]]) {
      ctx.beginPath();
      if (spot < 0.5) ctx.arc(x, y, 0.0145, 0, TAU);
      else {
        ctx.moveTo(x, y - 0.022);
        ctx.lineTo(x + 0.017, y);
        ctx.lineTo(x, y + 0.022);
        ctx.lineTo(x - 0.017, y);
      }
      ctx.fill();
    }
  }
  face(doll);
  if (px < 34) return;
  mirrored(ctx, () =>
    paint(ctx, second.deep, () => {
      ctx.moveTo(0.004, -0.632);
      ctx.bezierCurveTo(0.05, -0.62, 0.1, -0.57, 0.095, -0.5);
      ctx.quadraticCurveTo(0.05, -0.53, 0.004, -0.6);
    }),
  );
  disc(ctx, second.mid, 0, -0.622, 0.03, 0.026);
}

function crest(doll: Doll) {
  const { ctx, second, bg, px, ornament, rank, petal, heart, apron: cloth } = doll;
  const arch = (grow: number) => {
    ctx.moveTo(-0.205 - grow, -0.72);
    ctx.bezierCurveTo(-0.34 - grow, -0.98 - grow, -0.12, -1.075 - grow, 0, -1.13 - grow);
    ctx.bezierCurveTo(0.12, -1.075 - grow, 0.34 + grow, -0.98 - grow, 0.205 + grow, -0.72);
  };
  paint(ctx, bg, () => arch(Math.max(0.026, 2.4 / px)));
  paint(ctx, second.mid, () => arch(0));
  if (px < 56) return;
  stroke(ctx, cloth, 0.013, () => {
    ctx.moveTo(-0.215, -0.8);
    ctx.bezierCurveTo(-0.27, -0.97, -0.1, -1.05, 0, -1.09);
    ctx.bezierCurveTo(0.1, -1.05, 0.27, -0.97, 0.215, -0.8);
  });
  if (ornament < 0.35 || rank < 0.2) return;
  for (const [x, y, r] of [[0, -1.045, 0.024], [0.09, -1.012, 0.019], [-0.09, -1.012, 0.019], [0.168, -0.955, 0.017], [-0.168, -0.955, 0.017], [0.213, -0.88, 0.014], [-0.213, -0.88, 0.014]]) {
    disc(ctx, contrastingColor(second.mid, [heart, petal, cloth], 1.7), x, y, r);
  }
}

function crownGirl(doll: Doll) {
  const { ctx, second, main, hair, px, rank, heart, apron: cloth } = doll;
  hemBand(doll, second.mid, cloth);
  sprinkle(doll, main.light, heart);
  apron(doll, -0.27, 0.155, 0.185);
  // A yoke with beads.
  paint(ctx, second.mid, () => {
    ctx.moveTo(-0.4, -0.66);
    ctx.lineTo(0.4, -0.66);
    ctx.lineTo(0.4, -0.54);
    ctx.quadraticCurveTo(0, -0.42, -0.4, -0.54);
  });
  disc(ctx, hair, 0, FACE - 0.02, 0.24, 0.215);
  face(doll);
  if (px < 34) return;
  if (rank > 0.3) {
    mirrored(ctx, () => {
      for (let i = 0; i < 4; i++) {
        disc(ctx, i % 2 ? lerpColor(hair, doll.pale, 0.16) : hair, 0.172 + i * 0.007, -0.665 + i * 0.052, 0.036 - i * 0.002, 0.034);
      }
      paint(ctx, main.light, () => {
        ctx.moveTo(0.195, -0.462);
        ctx.lineTo(0.15, -0.425);
        ctx.lineTo(0.152, -0.492);
        ctx.lineTo(0.195, -0.462);
        ctx.lineTo(0.24, -0.425);
        ctx.lineTo(0.238, -0.492);
      });
    });
  }
  if (px > 60) {
    ctx.fillStyle = contrastingColor(second.mid, [heart, cloth], 1.7);
    for (let i = -3; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(i * 0.034, -0.592 - (i / 3) ** 2 * 0.034, 0.0165, 0, TAU);
      ctx.fill();
    }
  }
}

function grandpa(doll: Doll) {
  const { ctx, second, main, skin, hair, ink, pale, px, rank, ornament, spot, heart, apron: cloth } = doll;
  const beard = spot < 0.4 ? lerpColor(pale, ink, 0.16) : hair;
  hemBand(doll, main.deep, second.light);
  // Coat front, belt and buttons.
  if (px > 40) {
    paint(ctx, second.mid, () => {
      ctx.moveTo(-0.055, -0.6);
      ctx.lineTo(0.055, -0.6);
      ctx.lineTo(0.055, 0.1);
      ctx.lineTo(-0.055, 0.1);
    });
    if (rank > 0.3 && ornament > 0.4 && px > 80) {
      mirrored(ctx, () => {
        stroke(ctx, main.light, 0.014, () => {
          ctx.moveTo(0.082, -0.62);
          ctx.lineTo(0.082, 0.1);
        });
        at(ctx, 0.165, -0.13, 0.062, 0, () => daisy({ ...doll, petal: main.light, heart: second.mid, leaf: main.light }));
        at(ctx, 0.17, -0.47, 0.05, 0, () => daisy({ ...doll, petal: main.light, heart: second.mid, leaf: main.light }));
      });
    }
    paint(ctx, doll.wood.deep, () => belt(ctx, -0.33, -0.27));
    paint(ctx, contrastingColor(doll.wood.deep, [heart, cloth], 1.8), () => ctx.rect(-0.045, -0.292, 0.09, 0.075));
    paint(ctx, doll.wood.deep, () => ctx.rect(-0.022, -0.272, 0.044, 0.035));
    if (px > 70) for (const y of [-0.17, -0.1]) disc(ctx, second.light, 0, y, 0.016);
  }
  disc(ctx, skin, 0, FACE, 0.18, 0.15);
  // The beard runs from ear to ear down to the chest.
  paint(ctx, beard, () => {
    ctx.moveTo(-0.205, -0.82);
    ctx.bezierCurveTo(-0.2, -0.6, -0.13, -0.44, 0, -0.39);
    ctx.bezierCurveTo(0.13, -0.44, 0.2, -0.6, 0.205, -0.82);
    ctx.bezierCurveTo(0.15, -0.72, 0.1, -0.745, 0, -0.745);
    ctx.bezierCurveTo(-0.1, -0.745, -0.15, -0.72, -0.205, -0.82);
  });
  if (px > 70) {
    stroke(ctx, contrastingColor(beard, [lerpColor(beard, ink, 0.3), lerpColor(beard, pale, 0.3)], 1.25), 0.011, () => {
      for (const x of [-0.08, 0, 0.08]) {
        ctx.moveTo(x, -0.62);
        ctx.quadraticCurveTo(x * 0.9, -0.55, x * 0.5, -0.49);
      }
    });
  }
  // Felt hat with a turned-up brim.
  paint(ctx, second.mid, () => {
    ctx.moveTo(-0.24, -0.88);
    ctx.lineTo(-0.24, -1.1);
    ctx.lineTo(0.24, -1.1);
    ctx.lineTo(0.24, -0.88);
  });
  paint(ctx, second.deep, () => belt(ctx, -0.935, -0.885, 0.02));
  if (px > 60 && ornament > 0.4) {
    ctx.fillStyle = second.light;
    for (let i = -3; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(i * 0.052, sagAt(-0.91, i * 0.052, 0.02), 0.011, 0, TAU);
      ctx.fill();
    }
  }
  const dark = contrastingColor(skin, [ink, doll.bg], 1.9);
  blush(doll, 0.1, -0.765, skin, 0.024);
  eyes(doll, 0.052, -0.808, dark, 0.95);
  if (px < 34) return;
  // Moustache under a round nose.
  mirrored(ctx, () =>
    paint(ctx, contrastRatio(beard, ink) > 3 ? lerpColor(beard, ink, 0.2) : lerpColor(beard, pale, 0.2), () => {
      ctx.moveTo(0, -0.748);
      ctx.bezierCurveTo(0.045, -0.775, 0.1, -0.74, 0.135, -0.755);
      ctx.bezierCurveTo(0.115, -0.7, 0.04, -0.695, 0, -0.728);
    }),
  );
  disc(ctx, lerpColor(skin, doll.red, 0.35), 0, -0.768, 0.024, 0.021);
}

// ── Animals ─────────────────────────────────────────────────────────────────

/** Fill the ears with a gap around them, so they stand clear of what is behind. */
function ears(doll: Doll, draw: (ctx: Ctx) => void, inner: string, drawInner: (ctx: Ctx) => void) {
  const { ctx, bg, main, px } = doll;
  mirrored(ctx, () => stroke(ctx, bg, Math.max(0.052, 4.8 / px), () => draw(ctx)));
  mirrored(ctx, () => {
    paint(ctx, main.mid, () => draw(ctx));
    if (px > 40) paint(ctx, inner, () => drawInner(ctx));
  });
}

function neckerchief(doll: Doll, color: Tone) {
  const { ctx, px, ornament, rank } = doll;
  paint(ctx, color.mid, () => belt(ctx, -0.645, -0.585, 0.03));
  if (px > 60 && rank > 0.2 && ornament > 0.4) {
    ctx.fillStyle = color.light;
    for (let i = -3; i <= 3; i++) {
      if (i === 0) continue;
      ctx.beginPath();
      ctx.arc(i * 0.052, sagAt(-0.614, i * 0.052, 0.03), 0.011, 0, TAU);
      ctx.fill();
    }
  }
}

function bowTie(doll: Doll, color: Tone) {
  const { ctx, px } = doll;
  if (px < 30) return;
  mirrored(ctx, () =>
    paint(ctx, color.mid, () => {
      ctx.moveTo(0, -0.585);
      ctx.bezierCurveTo(0.04, -0.64, 0.12, -0.665, 0.125, -0.63);
      ctx.quadraticCurveTo(0.135, -0.58, 0.125, -0.53);
      ctx.bezierCurveTo(0.12, -0.5, 0.04, -0.53, 0, -0.585);
    }),
  );
  disc(ctx, color.deep, 0, -0.583, 0.028);
}

const bear: Theme = {
  wide: { neck: 0.2, head: 0.218 },
  scale: 0.97,
  ears: (doll) =>
    ears(
      doll,
      (ctx) => ctx.arc(0.155, -0.952, 0.068, 0, TAU),
      doll.main.light,
      (ctx) => ctx.arc(0.158, -0.958, 0.036, 0, TAU),
    ),
  paint: (doll) => {
    const { ctx, main, second, ink, apron: cloth, px } = doll;
    hemBand(doll, second.mid, cloth);
    apron(doll, -0.28, 0.16, 0.19);
    if (px > 50) {
      mirrored(ctx, () => {
        disc(ctx, main.deep, 0.215, -0.41, 0.052, 0.098, 0.5);
        stroke(ctx, main.mid, 0.011, () => {
          for (const d of [-0.022, 0.012]) {
            ctx.moveTo(0.178 + d, -0.352);
            ctx.lineTo(0.17 + d, -0.33);
          }
        });
      });
    }
    bowTie(doll, second);
    const nose = contrastingColor(cloth, [ink, doll.bg], 3);
    disc(ctx, cloth, 0, -0.745, 0.088, 0.066);
    disc(ctx, nose, 0, -0.775, 0.031, 0.022);
    if (px > 50) {
      stroke(ctx, nose, 0.011, () => {
        ctx.moveTo(0, -0.76);
        ctx.lineTo(0, -0.735);
        ctx.moveTo(-0.032, -0.727);
        ctx.quadraticCurveTo(-0.012, -0.712, 0, -0.735);
        ctx.quadraticCurveTo(0.012, -0.712, 0.032, -0.727);
      });
    }
    blush(doll, 0.132, -0.768, main.mid, 0.028);
    eyes(doll, 0.083, -0.835, contrastingColor(main.mid, [ink, cloth], 2.6), 1.05);
  },
};

const cat: Theme = {
  wide: { neck: 0.186, head: 0.216 },
  scale: 0.93,
  ears: (doll) =>
    ears(
      doll,
      (ctx) => {
        ctx.moveTo(0.05, -0.97);
        ctx.quadraticCurveTo(0.14, -1.05, 0.19, -1.1);
        ctx.quadraticCurveTo(0.215, -0.98, 0.21, -0.85);
      },
      doll.main.light,
      (ctx) => {
        ctx.moveTo(0.105, -0.97);
        ctx.lineTo(0.175, -1.045);
        ctx.lineTo(0.188, -0.91);
      },
    ),
  paint: (doll) => {
    const { ctx, main, second, ink, red, apron: cloth, px, rank, ornament } = doll;
    hemBand(doll, second.mid, cloth);
    if (px > 50 && ornament > 0.3) {
      mirrored(ctx, () =>
        stroke(ctx, main.deep, 0.024, () => {
          for (const y of [-0.46, -0.4, -0.2]) {
            ctx.moveTo(0.32, y - 0.02);
            ctx.quadraticCurveTo(0.24, y + 0.005, 0.205, y + 0.02);
          }
        }),
      );
    }
    apron(doll, -0.29, 0.15, 0.175);
    // The tail comes round from the back.
    if (px > 40) {
      const tail = () => {
        ctx.moveTo(0.3, -0.13);
        ctx.bezierCurveTo(0.24, -0.01, 0.06, -0.02, 0.03, -0.09);
        ctx.quadraticCurveTo(0.02, -0.13, 0.055, -0.135);
      };
      stroke(ctx, main.mid, 0.086, tail);
      stroke(ctx, main.deep, 0.058, tail);
    }
    neckerchief(doll, second);
    if (px > 40) {
      const bell = contrastingColor(second.mid, [doll.heart, cloth, doll.petal], 1.7);
      disc(ctx, bell, 0, -0.55, 0.036);
      if (px > 70) stroke(ctx, contrastingColor(bell, [ink, cloth], 2), 0.01, () => {
        ctx.moveTo(-0.024, -0.553);
        ctx.lineTo(0.024, -0.553);
        ctx.moveTo(0, -0.548);
        ctx.lineTo(0, -0.528);
      });
    }
    const dark = contrastingColor(main.mid, [ink, cloth], 2.6);
    if (rank > 0.2 && px > 60) {
      stroke(ctx, main.deep, 0.022, () => {
        for (const x of [-0.045, 0, 0.045]) {
          ctx.moveTo(x, -0.985);
          ctx.lineTo(x * 0.8, -0.915 + Math.abs(x) * 0.6);
        }
      });
    }
    mirrored(ctx, () => disc(ctx, cloth, 0.037, -0.742, 0.05, 0.04));
    if (px > 34) {
      paint(ctx, contrastingColor(cloth, [red, ink], 1.8), () => {
        ctx.moveTo(-0.022, -0.784);
        ctx.lineTo(0.022, -0.784);
        ctx.lineTo(0, -0.76);
      });
    }
    if (px > 64) {
      mirrored(ctx, () => {
        stroke(ctx, dark, 0.009, () => {
          ctx.moveTo(0.1, -0.752);
          ctx.lineTo(0.19, -0.772);
          ctx.moveTo(0.1, -0.732);
          ctx.lineTo(0.188, -0.722);
        });
      });
    }
    if (px < 26) return;
    // Almond eyes with a slit.
    mirrored(ctx, () => {
      if (px > 60) {
        paint(ctx, cloth, () => {
          ctx.moveTo(0.044, -0.828);
          ctx.quadraticCurveTo(0.088, -0.885, 0.136, -0.856);
          ctx.quadraticCurveTo(0.106, -0.8, 0.044, -0.828);
        });
        disc(ctx, contrastingColor(cloth, [ink, doll.bg], 3), 0.09, -0.843, 0.013, 0.025);
      } else disc(ctx, dark, 0.085, -0.84, 0.02);
    });
  },
};

const owl: Theme = {
  wide: { neck: 0.222, head: 0.226, belly: 0.282 },
  scale: 0.94,
  ears: (doll) =>
    ears(
      doll,
      (ctx) => {
        ctx.moveTo(0.02, -0.98);
        ctx.quadraticCurveTo(0.14, -1.0, 0.235, -1.075);
        ctx.quadraticCurveTo(0.245, -0.95, 0.2, -0.86);
      },
      doll.main.deep,
      (ctx) => {
        ctx.moveTo(0.11, -0.975);
        ctx.quadraticCurveTo(0.17, -0.995, 0.215, -1.035);
        ctx.quadraticCurveTo(0.215, -0.95, 0.19, -0.9);
      },
    ),
  paint: (doll) => {
    const { ctx, main, second, ink, heart, apron: cloth, px, ornament, rank } = doll;
    // Breast feathers in rows of scallops.
    disc(ctx, cloth, 0, -0.29, 0.19, 0.27);
    if (px > 46) {
      const rows = rank > 0.3 ? 5 : 3;
      const size = rank > 0.3 ? 0.042 : 0.062;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(0, -0.29, 0.175, 0.25, 0, 0, TAU);
      ctx.clip();
      for (let row = 0; row < rows; row++) {
        const y = -0.5 + row * size * 2;
        const color = row % 2 || ornament < 0.4 ? doll.petal : second.mid;
        paint(ctx, color, () => {
          for (let i = -3; i <= 3; i++) {
            const x = (i + (row % 2) * 0.5) * size * 2;
            ctx.moveTo(x + size * 0.86, y);
            ctx.arc(x, y, size * 0.86, 0, Math.PI);
          }
        });
        if (px > 110 && ornament > 0.55) {
          ctx.fillStyle = cloth;
          for (let i = -3; i <= 3; i++) {
            ctx.beginPath();
            ctx.arc((i + (row % 2) * 0.5) * size * 2, y + size * 0.32, size * 0.24, 0, TAU);
            ctx.fill();
          }
        }
      }
      ctx.restore();
    }
    mirrored(ctx, () => {
      paint(ctx, main.deep, () => {
        ctx.moveTo(0.3, -0.62);
        ctx.bezierCurveTo(0.17, -0.55, 0.1, -0.3, 0.2, -0.1);
        ctx.bezierCurveTo(0.24, -0.12, 0.3, -0.2, 0.34, -0.3);
      });
      if (px > 70 && ornament > 0.4) {
        stroke(ctx, second.mid, 0.018, () => {
          for (let i = 0; i < 3; i++) {
            ctx.moveTo(0.17 + i * 0.012, -0.42 + i * 0.09);
            ctx.quadraticCurveTo(0.21, -0.36 + i * 0.09, 0.27, -0.4 + i * 0.09);
          }
        });
      }
    });
    if (px > 40) {
      const claw = contrastingColor(cloth, [heart, main.deep], 1.6);
      mirrored(ctx, () => {
        for (const x of [0.045, 0.075, 0.105]) disc(ctx, claw, x, -0.028, 0.017, 0.032);
      });
    }
    // Face discs, eyes and beak.
    mirrored(ctx, () => disc(ctx, cloth, 0.092, -0.795, 0.106));
    if (px > 40) mirrored(ctx, () => stroke(ctx, second.mid, 0.017, () => ctx.arc(0.092, -0.795, 0.083, 0, TAU)));
    const dark = contrastingColor(cloth, [ink, doll.bg], 3);
    mirrored(ctx, () => {
      disc(ctx, dark, 0.085, -0.795, 0.046);
      if (px > 50) disc(ctx, cloth, 0.098, -0.81, 0.0155);
    });
    paint(ctx, contrastingColor(cloth, [doll.red, main.deep], 1.7), () => {
      ctx.moveTo(-0.034, -0.765);
      ctx.quadraticCurveTo(0, -0.8, 0.034, -0.765);
      ctx.quadraticCurveTo(0.022, -0.7, 0, -0.672);
      ctx.quadraticCurveTo(-0.022, -0.7, -0.034, -0.765);
    });
  },
};

const fox: Theme = {
  wide: { neck: 0.178, head: 0.216 },
  scale: 0.92,
  ears: (doll) =>
    ears(
      doll,
      (ctx) => {
        ctx.moveTo(0.035, -0.965);
        ctx.quadraticCurveTo(0.13, -1.07, 0.205, -1.12);
        ctx.quadraticCurveTo(0.24, -0.98, 0.212, -0.83);
      },
      doll.main.deep,
      (ctx) => {
        ctx.moveTo(0.1, -0.985);
        ctx.lineTo(0.19, -1.07);
        ctx.lineTo(0.198, -0.9);
      },
    ),
  paint: (doll) => {
    const { ctx, main, second, ink, apron: cloth, px } = doll;
    hemBand(doll, main.deep, cloth);
    apron(doll, -0.29, 0.155, 0.185);
    neckerchief(doll, second);
    if (px > 34) {
      paint(ctx, second.deep, () => {
        ctx.moveTo(-0.1, -0.6);
        ctx.quadraticCurveTo(0, -0.565, 0.1, -0.6);
        ctx.lineTo(0, -0.475);
      });
    }
    // White cheeks that meet at the nose.
    mirrored(ctx, () =>
      paint(ctx, cloth, () => {
        ctx.moveTo(0, -0.79);
        ctx.bezierCurveTo(0.06, -0.8, 0.1, -0.88, 0.26, -0.87);
        ctx.lineTo(0.26, -0.72);
        ctx.quadraticCurveTo(0.14, -0.64, 0, -0.66);
      }),
    );
    const dark = contrastingColor(cloth, [ink, doll.bg], 3);
    disc(ctx, dark, 0, -0.722, 0.032, 0.025);
    smile(doll, -0.688, dark, 0.024);
    eyes(doll, 0.088, -0.81, dark, 1.05);
  },
};

const rabbit: Theme = {
  wide: { neck: 0.18, head: 0.208 },
  scale: 0.84,
  ears: (doll) =>
    ears(
      doll,
      (ctx) => {
        ctx.moveTo(0.02, -0.95);
        ctx.bezierCurveTo(0.0, -1.12, 0.08, -1.31, 0.15, -1.3);
        ctx.bezierCurveTo(0.225, -1.28, 0.21, -1.05, 0.16, -0.92);
      },
      doll.main.light,
      (ctx) => {
        ctx.moveTo(0.072, -0.98);
        ctx.bezierCurveTo(0.065, -1.1, 0.1, -1.24, 0.145, -1.24);
        ctx.bezierCurveTo(0.18, -1.23, 0.165, -1.06, 0.13, -0.97);
      },
    ),
  paint: (doll) => {
    const { ctx, main, second, ink, red, apron: cloth, px } = doll;
    hemBand(doll, second.mid, cloth);
    sprinkle(doll, main.light, doll.heart);
    apron(doll);
    bowTie(doll, second);
    mirrored(ctx, () => disc(ctx, cloth, 0.036, -0.735, 0.046, 0.038));
    disc(ctx, contrastingColor(cloth, [red, ink], 1.8), 0, -0.772, 0.02, 0.016);
    if (px > 50) {
      paint(ctx, cloth, () => ctx.rect(-0.02, -0.715, 0.04, 0.04));
      stroke(ctx, main.deep, 0.008, () => {
        ctx.moveTo(0, -0.7);
        ctx.lineTo(0, -0.677);
      });
    }
    blush(doll, 0.122, -0.752, main.mid, 0.028);
    eyes(doll, 0.08, -0.822, contrastingColor(main.mid, [ink, cloth], 2.6), 1.1);
  },
};

const scarf: Theme = { paint: scarfGirl };
const crown: Theme = { scale: 0.92, ears: crest, paint: crownGirl };
const elder: Theme = { wide: { neck: 0.19 }, paint: grandpa };

/** People and animals take turns along a row. `hue` is the natural colour of an animal. */
const THEMES: readonly { theme: Theme; motifs: readonly Motif[]; hue?: number }[] = [
  { theme: scarf, motifs: PEOPLE_MOTIFS },
  { theme: bear, motifs: [pot, berries, sweetheart], hue: 26 },
  { theme: crown, motifs: PEOPLE_MOTIFS },
  { theme: cat, motifs: [fish] },
  { theme: elder, motifs: [daisy] },
  { theme: owl, motifs: [daisy] },
  { theme: scarf, motifs: PEOPLE_MOTIFS },
  { theme: fox, motifs: [berries, tulip, daisy], hue: 16 },
  { theme: crown, motifs: PEOPLE_MOTIFS },
  { theme: rabbit, motifs: [tulip, sweetheart, daisy] },
];

const FLOATERS = [daisy, sweetheart, tulip, bird, berries];

// ── Rows ────────────────────────────────────────────────────────────────────

const ROW = { doll: 0.43, trim: 0.07 };

interface Standing {
  x: number;
  /** Height as a share of the tallest doll in the row. */
  h: number;
  rank: number;
  part: 'whole' | 'open' | 'cap';
}

/** Where the dolls of one family stand, from 0 to the returned width. */
function lineUp(size: number, rand: Rand, half: number): { dolls: Standing[]; width: number } {
  const [order, opened, which] = [rand(), rand() < 0.4, rand()];
  const last = [0.52, 0.44, 0.37, 0.32, 0.28][size - 3];
  const members = Array.from({ length: size }, (_, i) => ({ h: last ** (i / (size - 1)), rank: 1 - i / (size - 1) }));
  const k = opened ? (which < 0.65 || size < 4 ? 0 : 1) : -1;
  const parts: Omit<Standing, 'x'>[] = [];
  members.forEach((member, i) => {
    if (i === k) parts.push({ ...member, part: 'open' });
    else if (i === k + 1 && k >= 0) parts.push({ h: members[k].h, rank: members[k].rank, part: 'cap' });
    else parts.push({ ...member, part: 'whole' });
  });
  // Falling to the right, to the left, or from the middle to both sides.
  const line: Omit<Standing, 'x'>[] = [];
  parts.forEach((part, i) => {
    if (order < 0.36 || (order >= 0.72 && i % 2 === 0)) line.push(part);
    else line.unshift(part);
  });
  let x = 0;
  const dolls = line.map((part, i) => {
    const reach = part.h * half;
    if (i > 0) x += (line[i - 1].h * half + reach) * 0.93;
    else x = reach;
    return { ...part, x };
  });
  return { dolls, width: x + line[line.length - 1].h * half };
}

// scheme-mode: semantic — clothes from fgColors, fur, leaves and wood from the closest hues, skin only beside warm palettes
export const nestingDollLineup: PatternGenerator = {
  name: 'nesting-doll-lineup',
  displayName: 'Nesting Doll Lineup',
  description:
    'Families of wooden nesting dolls lined up from tall to tiny: kerchiefs, crowns and beards beside bears, cats, owls, foxes and rabbits, with painted folk flowers and a few dolls opened.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dollSize = getParam(options, paramDefs, 'dollSize');
    const familySize = Math.round(getParam(options, paramDefs, 'familySize'));
    const ornament = getParam(options, paramDefs, 'ornament');
    const granularity = getParam(options, paramDefs, 'granularity');
    const places = forkPlaces(rand);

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
      const mid = dark ? lerpColor(color, pale, 0.12) : color;
      return { mid, light: lerpColor(mid, pale, 0.56), deep: lerpColor(mid, ink, dark ? 0.55 : 0.36) };
    };
    // With few colours, tints step in so that a scarf still differs from a dress.
    const distinct = [...new Set(pool)];
    const dyes = distinct.length < 3 ? distinct.flatMap((color) => [color, lerpColor(color, pale, 0.42), lerpColor(color, ink, 0.3)]) : pool;
    const tones = [...new Set(dyes)].map(tone);
    const red = nearestHue(vivid, 6);
    const wood = tone(lerpColor(nearestHue(vivid, 34), pale, 0.4));
    const warm = distinct.length > 2 && contrastRatio(pale, ink) > 3 && hasWarmth([bg, ...fgColors]);
    /** Deepen a colour until it reads on the pale apron. */
    const onPale = (color: string, ratio = 2) => {
      let result = color;
      for (let i = 0; i < 6 && contrastRatio(result, pale) < ratio; i++) result = lerpColor(result, ink, 0.14);
      return result;
    };
    const leafColor = onPale(nearestHue(vivid, 130));
    const shop: Workshop = { ctx, bg, pale, ink, wood, leaf: leafColor, red, ornament };

    const unit = Math.min(width, height) / granularity;
    const tall = ROW.doll * dollSize;
    const pitch = tall + ROW.trim;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const start = places(0)();

    const familyAt = (row: number, index: number, roll: Rand): Family => {
      const turn = index + row * 3 + Math.floor(start * THEMES.length);
      const { theme, motifs, hue } = THEMES[wrapIndex(turn, THEMES.length)];
      const [a, b, c, d, e, f, g, h, spot, hem] = Array.from({ length: 10 }, () => roll());
      const own = Math.floor(a * tones.length);
      const main = hue === undefined ? tones[wrapIndex(turn + Math.floor(start * 97), tones.length)] : tone(nearestHue(vivid, hue));
      const others = tones.filter((candidate) => contrastRatio(candidate.mid, main.mid) >= 1.25 && candidate.mid !== main.mid);
      const second = others.length ? others[wrapIndex(own + index, others.length)] : { mid: main.light, light: pale, deep: main.deep };
      const cloth = lerpColor(pale, main.mid, 0.07);
      const paints = [...tones.map((candidate) => candidate.mid)];
      const petal = onPale(contrastRatio(pick(paints, b), pale) < 1.25 ? red : pick(paints, b));
      const skins = ['#f6cfae', '#efbd95', '#d79a6c', '#b0774d', '#8f5b3c'];
      const hairs = ['#4a2f22', '#8a4b22', '#c98a35', '#2b2220'];
      return {
        ...shop,
        main,
        second,
        petal,
        heart: contrastingColor(petal, [nearestHue(vivid, 44), pick(paints, c), cloth], 1.5),
        apron: cloth,
        skin: warm ? pick(skins, d) : lerpColor(pale, main.mid, 0.16),
        hair: warm ? pick(hairs, d > 0.7 ? 0.9 : e) : lerpColor(ink, main.mid, 0.3),
        build: { belly: 0.262 + f * 0.026, neck: 0.158 + g * 0.02, head: 0.196 + h * 0.012, ...theme.wide },
        motif: pick(motifs, e),
        spot,
        hem,
        theme,
      };
    };

    const drawFamily = (row: number, index: number, left: number, line: ReturnType<typeof lineUp>, ground: number, roll: Rand) => {
      const family = familyAt(row, index, roll);
      const rolls = Array.from({ length: 24 }, () => roll());
      const place = (standing: Standing, sink: number, draw: (doll: Doll) => void) => {
        const size = tall * standing.h * (family.theme.scale ?? 1);
        ctx.save();
        ctx.translate(left + standing.x, ground + sink);
        ctx.scale(size, size);
        draw({ ...family, px: size * unit, rank: standing.rank });
        ctx.restore();
      };
      // Small ornaments fill the air above the smaller dolls.
      line.dolls.forEach((standing, i) => {
        const room = tall * (1 - standing.h);
        if (standing.part === 'cap' || room < tall * 0.3 || rolls[i + 16] > 0.15 + ornament) return;
        const r = Math.min(0.044, room * 0.17, standing.h * half * 0.84);
        if (r * unit < 3.5) return;
        const faded = (color: string) => lerpColor(bg, color, 0.5);
        at(ctx, left + standing.x + (rolls[i] - 0.5) * 0.02, ground - tall + room * (0.4 + rolls[i + 8] * 0.16), r, (rolls[i + 16] - 0.5) * 0.7, () =>
          pick(FLOATERS, rolls[i + 8])({
            ctx,
            px: r * unit * 6,
            petal: faded(i % 2 ? family.main.mid : family.second.mid),
            heart: faded(family.wood.mid),
            leaf: faded(family.leaf),
            apron: bg,
          }),
        );
      });
      const byHeight = [...line.dolls].sort((a, b) => b.h - a.h);
      for (const standing of byHeight) {
        const sink = (1 - standing.h) * 0.012;
        place(standing, sink, (doll) => {
          const cap = standing.part === 'cap';
          disc(ctx, lerpColor(bg, ink === bg ? pale : ink, 0.16), 0.03, 0.01, cap ? 0.2 : 0.27, cap ? 0.02 : 0.035);
          if (standing.part === 'whole') drawDoll(doll);
          else if (cap) {
            const r = doll.build.belly;
            const lean = (rolls[1] < 0.5 ? -1 : 1) * 0.3;
            ctx.translate(0, -r * Math.sin(Math.abs(lean)) + 0.01);
            ctx.rotate(lean);
            ctx.translate(0, -SEAM);
            disc(ctx, bg, 0, SEAM, r + 0.03, r * 0.16 + 0.03);
            disc(ctx, doll.wood.deep, 0, SEAM, r, r * 0.16);
            drawDoll(doll, 'top');
            stroke(ctx, doll.wood.light, Math.max(0.014, 1 / doll.px), () => ctx.ellipse(0, SEAM, r, r * 0.16, 0, 0, TAU));
          } else {
            const r = doll.build.belly * 0.985;
            disc(ctx, bg, 0, SEAM, r + 0.03, r * 0.16 + 0.03);
            disc(ctx, doll.wood.deep, 0, SEAM, r, r * 0.16);
            at(ctx, 0, -0.1, line.dolls.length > 3 ? 0.77 : 0.72, 0, () => drawDoll({ ...doll, px: doll.px * 0.77, rank: doll.rank * 0.8 }));
            drawDoll(doll, 'bottom');
            stroke(ctx, doll.wood.light, Math.max(0.014, 1 / doll.px), () => ctx.ellipse(0, SEAM, r, r * 0.16, 0, 0, Math.PI));
          }
        });
      }
    };

    /** The shelf under a row, with a scalloped paper edge. */
    const shelf = (row: number, ground: number) => {
      const color = tones[wrapIndex(row * 2 + 1 + Math.floor(start * 31), tones.length)];
      const thick = 0.014;
      const wave = 0.036;
      paint(ctx, color.mid, () => {
        ctx.rect(-halfW - 0.1, ground + 0.004, halfW * 2 + 0.2, thick);
        for (let i = Math.floor(-halfW / wave) - 1; i <= halfW / wave + 1; i++) {
          ctx.moveTo((i + 1) * wave, ground + thick);
          ctx.arc((i + 0.5) * wave, ground + thick, wave / 2, 0, Math.PI);
        }
      });
      if (wave * unit < 7) return;
      paint(ctx, contrastingColor(color.mid, [color.light, bg], 1.6), () => {
        for (let i = Math.floor(-halfW / wave) - 1; i <= halfW / wave + 1; i++) {
          ctx.moveTo((i + 0.5) * wave + 0.005, ground + thick + 0.004);
          ctx.arc((i + 0.5) * wave, ground + thick + 0.004, 0.005, 0, TAU);
        }
      });
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const half = 0.285 * tall;
    const gap = 0.035;
    const lastRow = Math.ceil(halfH / pitch) + 1;
    for (let row = -lastRow; row <= lastRow; row++) {
      const ground = row * pitch - ROW.trim * 0.55;
      if (ground < -halfH - 0.1 || ground - tall * 1.05 > halfH) continue;
      shelf(row, ground);
      const line = (index: number) => {
        const roll = places(1, row, index);
        return { roll, ...lineUp(familySize, roll, half) };
      };
      const first = line(0);
      let left = -first.width * places(2, row)();
      const show = (index: number, x: number, { roll, ...family }: ReturnType<typeof line>) => {
        if (x > halfW + 0.1 || x + family.width < -halfW - 0.1) return;
        drawFamily(row, index, x, family, ground, roll);
      };
      const origin = left;
      show(0, left, first);
      left += first.width + gap;
      for (let index = 1; left < halfW + 0.1; index++) {
        const next = line(index);
        show(index, left, next);
        left += next.width + gap;
      }
      let right = origin - gap;
      for (let index = -1; right > -halfW - 0.1; index--) {
        const next = line(index);
        show(index, right - next.width, next);
        right -= next.width + gap;
      }
    }
    ctx.restore();
  },
};
