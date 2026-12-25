import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shoeSize', label: 'Shoe Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shoeMix', label: 'Shoe Mix (few to all kinds)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'stitching', label: 'Stitching', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = () => void;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

/** Colours of one shoe. Lengths are in half shoe lengths, `px` tells how many pixels one of them has. */
interface Shoe {
  ctx: Ctx;
  px: number;
  main: Tone;
  second: Tone;
  third: Tone;
  sole: Tone;
  lace: string;
  gap: string;
  lining: string;
  stitching: number;
  motif: number;
  print: number;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function clipped(ctx: Ctx, outline: Trace, draw: Trace) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

/** Filled shape with a gap line around it, so neighbours of one colour stay apart. */
function cut(ctx: Ctx, color: string, gap: string, draw: Trace, width = 0.045) {
  stroke(ctx, gap, width, draw);
  paint(ctx, color, draw);
}

/** Clipped panels leave a hairline of the body colour on the outline. The gap colour covers it. */
function rim({ ctx, gap, px }: Pick<Shoe, 'ctx' | 'gap' | 'px'>, draw: Trace) {
  stroke(ctx, gap, 1.7 / px, draw);
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

/** One panel seam: a thin edge line and, inside it, one or two rows of stitches. */
function seam(shoe: Shoe, tone: Tone, draw: Trace, dx: number, dy: number) {
  const { ctx, px, stitching } = shoe;
  stroke(ctx, tone.deep, Math.max(0.013, 0.8 / px), draw);
  if (px < 24) return;
  ctx.save();
  ctx.setLineDash([Math.max(0.03 + 0.016 * stitching, 2 / px), Math.max(0.03, 1.8 / px)]);
  const thread = contrastingColor(tone.mid, [shoe.lace, tone.light, tone.deep], 1.5);
  const width = Math.max(0.006 + 0.021 * stitching, 0.5 / px);
  const rows = stitching > 0.5 && px > 44 ? [1, 2.1] : [1];
  for (const row of rows) {
    ctx.save();
    ctx.translate(dx * row, dy * row);
    stroke(ctx, thread, width, draw);
    ctx.restore();
  }
  ctx.restore();
}

// ── Soles. The upper stands on y = -thickness. ──────────────────────────────

interface Sole {
  thick: number;
  draw: (shoe: Shoe) => void;
}

const flatSole: Sole = {
  thick: 0.17,
  draw: (shoe) => {
    const { ctx, px, sole, second, gap } = shoe;
    const outline = () => {
      ctx.moveTo(-0.98, -0.185);
      ctx.quadraticCurveTo(-1.02, -0.02, -0.93, 0);
      ctx.lineTo(0.9, 0);
      ctx.quadraticCurveTo(1.06, -0.02, 1.05, -0.2);
      ctx.quadraticCurveTo(0.98, -0.165, 0.8, -0.165);
      ctx.lineTo(-0.8, -0.165);
      ctx.closePath();
    };
    cut(ctx, sole.mid, gap, outline);
    clipped(ctx, outline, () => {
      paint(ctx, second.mid, () => ctx.rect(-1.1, -0.115, 2.3, 0.032));
      paint(ctx, sole.deep, () => ctx.rect(-1.1, -0.04, 2.3, 0.05));
      if (px > 50) {
        stroke(ctx, sole.deep, 0.014, () => {
          for (let i = 0; i < 9; i++) {
            ctx.moveTo(0.82 + i * 0.026, -0.15);
            ctx.lineTo(0.82 + i * 0.026, -0.05);
          }
        });
      }
    });
    rim(shoe, outline);
  },
};

const cupSole: Sole = {
  thick: 0.21,
  draw: (shoe) => {
    const { ctx, sole, gap, px, stitching } = shoe;
    const outline = () => {
      ctx.moveTo(-0.985, -0.24);
      ctx.bezierCurveTo(-1.03, -0.1, -1.0, 0, -0.9, 0);
      ctx.lineTo(0.74, 0);
      ctx.bezierCurveTo(0.95, 0, 1.08, -0.08, 1.06, -0.26);
      ctx.quadraticCurveTo(0.9, -0.2, 0.7, -0.2);
      ctx.lineTo(-0.75, -0.2);
      ctx.closePath();
    };
    cut(ctx, sole.mid, gap, outline);
    clipped(ctx, outline, () => {
      paint(ctx, shoe.third.mid, () => ctx.rect(-1.1, -0.055, 2.3, 0.07));
      if (px > 34) {
        ctx.setLineDash([0.04 + 0.015 * stitching, 0.035]);
        stroke(ctx, sole.deep, Math.max(0.014, 0.8 / px), () => {
          ctx.moveTo(-0.96, -0.155);
          ctx.lineTo(0.72, -0.155);
          ctx.quadraticCurveTo(0.9, -0.16, 1.04, -0.21);
        });
        ctx.setLineDash([]);
      }
    });
    rim(shoe, outline);
  },
};

const chunkySole: Sole = {
  thick: 0.3,
  draw: (shoe) => {
    const { ctx, sole, second, third, gap } = shoe;
    const outline = () => {
      ctx.moveTo(-0.98, -0.36);
      ctx.bezierCurveTo(-1.12, -0.24, -1.1, -0.06, -0.98, 0);
      ctx.lineTo(-0.52, 0);
      ctx.quadraticCurveTo(-0.42, -0.07, -0.3, -0.07);
      ctx.quadraticCurveTo(-0.16, -0.07, -0.08, 0);
      ctx.lineTo(0.62, 0);
      ctx.bezierCurveTo(0.9, -0.01, 1.12, -0.12, 1.09, -0.32);
      ctx.quadraticCurveTo(0.9, -0.24, 0.6, -0.27);
      ctx.bezierCurveTo(0.2, -0.31, -0.1, -0.24, -0.4, -0.28);
      ctx.quadraticCurveTo(-0.7, -0.32, -0.98, -0.36);
      ctx.closePath();
    };
    cut(ctx, sole.mid, gap, outline);
    clipped(ctx, outline, () => {
      paint(ctx, second.mid, () => {
        ctx.moveTo(-1.2, -0.2);
        ctx.bezierCurveTo(-0.9, -0.24, -0.72, -0.06, -0.48, -0.08);
        ctx.lineTo(-0.5, 0.1);
        ctx.lineTo(-1.2, 0.1);
      });
      paint(ctx, third.mid, () => {
        ctx.moveTo(-0.06, 0.1);
        ctx.quadraticCurveTo(0.1, -0.09, 0.4, -0.08);
        ctx.quadraticCurveTo(0.9, -0.08, 1.2, -0.2);
        ctx.lineTo(1.2, 0.1);
      });
      stroke(ctx, sole.deep, 0.022, () => {
        ctx.moveTo(-0.98, -0.27);
        ctx.bezierCurveTo(-0.6, -0.28, -0.5, -0.12, -0.2, -0.14);
        ctx.bezierCurveTo(0.2, -0.17, 0.5, -0.2, 1.1, -0.23);
      });
    });
    rim(shoe, outline);
  },
};

const runnerSole: Sole = {
  thick: 0.24,
  draw: (shoe) => {
    const { ctx, sole, second, gap, px } = shoe;
    const outline = () => {
      ctx.moveTo(-0.94, -0.3);
      ctx.quadraticCurveTo(-1.14, -0.24, -1.12, -0.14);
      ctx.quadraticCurveTo(-1.02, 0, -0.84, 0);
      ctx.lineTo(0.5, 0);
      ctx.quadraticCurveTo(0.88, -0.01, 1.08, -0.17);
      ctx.quadraticCurveTo(1.08, -0.24, 1.0, -0.26);
      ctx.quadraticCurveTo(0.6, -0.2, 0.2, -0.22);
      ctx.quadraticCurveTo(-0.4, -0.24, -0.94, -0.3);
      ctx.closePath();
    };
    cut(ctx, sole.mid, gap, outline);
    clipped(ctx, outline, () => {
      paint(ctx, second.mid, () => {
        ctx.moveTo(-1.2, -0.03);
        ctx.lineTo(-0.2, -0.045);
        ctx.quadraticCurveTo(0.6, -0.03, 1.2, -0.2);
        ctx.lineTo(1.2, 0.1);
        ctx.lineTo(-1.2, 0.1);
      });
      paint(ctx, sole.deep, () => {
        ctx.moveTo(-1.08, -0.18);
        ctx.quadraticCurveTo(-0.5, -0.17, -0.1, -0.09);
        ctx.quadraticCurveTo(-0.6, -0.07, -1.08, -0.12);
      });
      if (px > 40) {
        stroke(ctx, gap, 0.02, () => {
          for (let i = 0; i < 8; i++) {
            ctx.moveTo(-0.8 + i * 0.2, 0.02);
            ctx.lineTo(-0.78 + i * 0.2, -0.045);
          }
        });
      }
    });
    rim(shoe, outline);
  },
};

const platformSole: Sole = {
  thick: 0.42,
  draw: (shoe) => {
    const { ctx, sole, second, gap } = shoe;
    const outline = () => {
      ctx.moveTo(-0.98, -0.43);
      ctx.quadraticCurveTo(-1.04, -0.2, -0.98, -0.02);
      ctx.lineTo(-0.94, 0);
      ctx.lineTo(0.88, 0);
      ctx.quadraticCurveTo(1.07, -0.08, 1.06, -0.42);
      ctx.quadraticCurveTo(0.9, -0.4, 0.7, -0.41);
      ctx.closePath();
    };
    cut(ctx, sole.mid, gap, outline);
    clipped(ctx, outline, () => {
      paint(ctx, second.mid, () => ctx.rect(-1.2, -0.27, 2.4, 0.1));
      paint(ctx, shoe.third.mid, () => ctx.rect(-1.2, -0.1, 2.4, 0.12));
      stroke(ctx, sole.deep, 0.016, () => {
        ctx.moveTo(-1.1, -0.345);
        ctx.lineTo(1.1, -0.345);
      });
    });
    rim(shoe, outline);
  },
};

const lugSole: Sole = {
  thick: 0.24,
  draw: (shoe) => {
    const { ctx, sole, third, gap } = shoe;
    const outline = () => {
      ctx.moveTo(-1.0, -0.28);
      ctx.lineTo(-1.04, -0.1);
      const teeth = 9;
      for (let i = 0; i < teeth; i++) {
        const x = -1.02 + (i / teeth) * 1.96;
        const lift = i > teeth - 3 ? (i - teeth + 3) * 0.035 : 0;
        ctx.lineTo(x + 0.02, -lift);
        ctx.lineTo(x + 0.13, -lift);
        ctx.lineTo(x + 0.16, -0.065 - lift);
        ctx.lineTo(x + 0.21, -0.065 - lift);
      }
      ctx.quadraticCurveTo(1.1, -0.16, 1.07, -0.3);
      ctx.quadraticCurveTo(0.8, -0.22, 0.6, -0.225);
      ctx.lineTo(-0.7, -0.225);
      ctx.closePath();
    };
    cut(ctx, third.mid, gap, outline);
    clipped(ctx, outline, () => {
      paint(ctx, sole.mid, () => {
        ctx.moveTo(-1.2, -0.4);
        ctx.lineTo(1.2, -0.4);
        ctx.lineTo(1.2, -0.2);
        ctx.quadraticCurveTo(0.7, -0.115, 0, -0.12);
        ctx.quadraticCurveTo(-0.6, -0.12, -1.2, -0.15);
      });
    });
    rim(shoe, outline);
  },
};

// ── Uppers ──────────────────────────────────────────────────────────────────

interface Kind {
  sole: Sole;
  /** Height of the collar at the heel and at the front, above the sole. */
  back: number;
  front: number;
  toe: 'cap' | 'guard' | 'perforated' | 'mesh' | 'plain';
  closure: 'laces' | 'straps' | 'gore' | 'sock';
  heel: 'counter' | 'strip' | 'curve' | 'none';
  ankleStrap?: boolean;
  overlays?: boolean;
  printed?: boolean;
}

const KINDS: readonly Kind[] = [
  { sole: cupSole, back: 0.56, front: 0.6, toe: 'perforated', closure: 'laces', heel: 'counter' },
  { sole: flatSole, back: 1.08, front: 1.12, toe: 'cap', closure: 'laces', heel: 'strip' },
  { sole: chunkySole, back: 0.6, front: 0.62, toe: 'guard', closure: 'laces', heel: 'curve', overlays: true },
  { sole: runnerSole, back: 0.56, front: 0.54, toe: 'mesh', closure: 'laces', heel: 'curve', overlays: true },
  { sole: flatSole, back: 0.5, front: 0.5, toe: 'plain', closure: 'gore', heel: 'strip', printed: true },
  { sole: cupSole, back: 1.0, front: 1.06, toe: 'perforated', closure: 'laces', heel: 'counter', ankleStrap: true },
  { sole: platformSole, back: 0.52, front: 0.56, toe: 'cap', closure: 'laces', heel: 'strip' },
  { sole: cupSole, back: 0.56, front: 0.58, toe: 'guard', closure: 'straps', heel: 'counter' },
  { sole: lugSole, back: 0.8, front: 0.86, toe: 'guard', closure: 'laces', heel: 'counter', overlays: true },
  { sole: runnerSole, back: 0.92, front: 1.0, toe: 'mesh', closure: 'sock', heel: 'curve' },
];

/** Side mark of the shoe, about 0.2 in radius around the middle of the side. */
function drawSideMark(shoe: Shoe, x: number, y: number) {
  const { ctx, second, third, motif } = shoe;
  ctx.save();
  ctx.translate(x, y);
  const kind = Math.floor(motif * 6);
  if (kind === 0) {
    // Rolling wave
    stroke(ctx, second.mid, 0.075, () => {
      ctx.moveTo(-0.34, 0.1);
      ctx.bezierCurveTo(-0.2, -0.22, -0.06, -0.16, -0.04, 0.0);
      ctx.bezierCurveTo(0.0, 0.16, 0.14, 0.06, 0.24, -0.1);
    });
  } else if (kind === 1) {
    // Half sun
    paint(ctx, second.mid, () => ctx.arc(-0.04, 0.12, 0.13, Math.PI, 0));
    stroke(ctx, second.mid, 0.034, () => {
      for (let i = 0; i <= 4; i++) {
        const a = Math.PI + (i / 4) * Math.PI;
        ctx.moveTo(-0.04 + Math.cos(a) * 0.18, 0.12 + Math.sin(a) * 0.18);
        ctx.lineTo(-0.04 + Math.cos(a) * 0.26, 0.12 + Math.sin(a) * 0.26);
      }
    });
  } else if (kind === 2) {
    // Two leaves
    for (const [turn, color] of [[-0.5, second.mid], [-1.35, third.mid]] as const) {
      ctx.save();
      ctx.translate(-0.12, 0.12);
      ctx.rotate(turn);
      paint(ctx, color, () => {
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(0.14, -0.13, 0.32, 0);
        ctx.quadraticCurveTo(0.14, 0.13, 0, 0);
      });
      ctx.restore();
    }
  } else if (kind === 3) {
    // Ring and dot
    stroke(ctx, second.mid, 0.05, () => ctx.arc(-0.05, 0.0, 0.12, 0, TAU));
    disc(ctx, third.mid, -0.05, 0.0, 0.05);
  } else if (kind === 4) {
    // Cloud
    paint(ctx, second.mid, () => {
      ctx.moveTo(-0.24, 0.1);
      ctx.arc(-0.19, 0.04, 0.08, Math.PI * 0.7, Math.PI * 1.6);
      ctx.arc(-0.05, -0.03, 0.12, Math.PI * 1.1, Math.PI * 1.95);
      ctx.arc(0.11, 0.03, 0.08, Math.PI * 1.4, Math.PI * 0.4);
      ctx.closePath();
    });
  } else {
    // Bold triangle
    paint(ctx, second.mid, () => {
      ctx.moveTo(-0.26, 0.12);
      ctx.lineTo(-0.02, -0.16);
      ctx.lineTo(0.1, 0.12);
      ctx.closePath();
    });
    disc(ctx, third.mid, 0.12, -0.08, 0.055);
  }
  ctx.restore();
}

/** Print for a cloth upper. */
function drawPrint(shoe: Shoe) {
  const { ctx, second, third, print, main } = shoe;
  const kind = Math.floor(print * 3);
  for (let row = 0; row < 6; row++) {
    for (let i = 0; i < 12; i++) {
      const x = -1.05 + (i + (row % 2) * 0.5) * 0.19;
      const y = 0.02 - row * 0.115;
      const color = (i + row) % 3 === 0 ? third.mid : second.mid;
      if (kind === 0) disc(ctx, color, x, y, 0.042);
      else if (kind === 1) {
        for (let k = 0; k < 5; k++) disc(ctx, color, x + Math.cos((k / 5) * TAU + row) * 0.038, y + Math.sin((k / 5) * TAU + row) * 0.038, 0.026);
        disc(ctx, main.light, x, y, 0.02);
      } else {
        stroke(ctx, color, 0.034, () => {
          const a = i * 2.4 + row * 1.7;
          ctx.moveTo(x - Math.cos(a) * 0.045, y - Math.sin(a) * 0.045);
          ctx.quadraticCurveTo(x + Math.sin(a) * 0.05, y - Math.cos(a) * 0.05, x + Math.cos(a) * 0.045, y + Math.sin(a) * 0.045);
        });
      }
    }
  }
}

function drawBow(shoe: Shoe, x: number, y: number, size: number) {
  const { ctx, lace, gap } = shoe;
  const loops = () => {
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x - 0.08 * size, y - 0.26 * size, x - 0.36 * size, y - 0.14 * size, x - 0.3 * size, y + 0.04 * size);
    ctx.bezierCurveTo(x - 0.26 * size, y + 0.14 * size, x - 0.1 * size, y + 0.06 * size, x, y);
    ctx.bezierCurveTo(x + 0.16 * size, y - 0.24 * size, x + 0.4 * size, y - 0.12 * size, x + 0.34 * size, y + 0.03 * size);
    ctx.bezierCurveTo(x + 0.28 * size, y + 0.13 * size, x + 0.12 * size, y + 0.05 * size, x, y);
    ctx.quadraticCurveTo(x - 0.1 * size, y + 0.16 * size, x - 0.07 * size, y + 0.34 * size);
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 0.14 * size, y + 0.1 * size, x + 0.17 * size, y + 0.3 * size);
  };
  stroke(ctx, gap, 0.075 * size, loops);
  stroke(ctx, lace, 0.042 * size, loops);
  disc(ctx, lace, x, y, 0.045 * size);
}

/** Shoe in side view, heel at -1, toe at 1, standing on y = 0. */
function drawSide(shoe: Shoe, kind: Kind, tied = true) {
  const { ctx, px, main, second, third, gap, lining, lace } = shoe;
  const { back, front, toe, closure, heel } = kind;
  const high = back > 0.7;
  const heelX = high ? -0.86 : -0.94;
  const frontX = mix(-0.3, -0.2, Math.min(1, (front - 0.5) * 1.6));
  // The edge that carries the eyelets, and the ridge of the tongue in front of it.
  const [edgeTop, edgeLow] = [{ x: frontX, y: -front }, { x: 0.24, y: -0.36 }];
  const [ridgeTop, ridgeLow] = [{ x: frontX + 0.17, y: -front - 0.03 }, { x: 0.36, y: -0.325 }];

  ctx.save();
  ctx.translate(0, -kind.sole.thick);

  const outline = () => {
    ctx.moveTo(-0.9, 0.08);
    ctx.bezierCurveTo(-1.02, -0.1, -0.97, -0.3, high ? -0.88 : -0.9, -0.44);
    if (high) ctx.quadraticCurveTo(-0.83, -0.62, heelX, -back);
    else ctx.quadraticCurveTo(-0.88, -0.5, heelX - 0.02, -back);
    ctx.quadraticCurveTo(heelX + 0.06, -back - 0.06, heelX + 0.12, -back + 0.01);
    ctx.bezierCurveTo(heelX + 0.26, -back + (high ? 0.1 : 0.17), frontX - 0.2, -front + 0.1, edgeTop.x, edgeTop.y);
    ctx.quadraticCurveTo(mix(edgeTop.x, edgeLow.x, 0.42) - 0.03, mix(edgeTop.y, edgeLow.y, 0.6), edgeLow.x, edgeLow.y);
    ctx.bezierCurveTo(0.42, -0.3, 0.6, -0.3, 0.74, -0.27);
    ctx.bezierCurveTo(0.94, -0.22, 1.04, -0.08, 1.0, 0.08);
    ctx.closePath();
  };

  // Tongue and the far side of the opening
  if (closure === 'laces' || closure === 'straps') {
    cut(ctx, third.mid, gap, () => {
      ctx.moveTo(edgeTop.x - 0.12, edgeTop.y + 0.2);
      ctx.lineTo(edgeTop.x - 0.04, edgeTop.y - 0.13);
      ctx.quadraticCurveTo(edgeTop.x + 0.03, edgeTop.y - 0.2, edgeTop.x + 0.14, edgeTop.y - 0.15);
      ctx.quadraticCurveTo(ridgeTop.x + 0.02, ridgeTop.y + 0.02, mix(ridgeTop.x, ridgeLow.x, 0.5) - 0.02, mix(ridgeTop.y, ridgeLow.y, 0.58));
      ctx.quadraticCurveTo(ridgeLow.x - 0.06, ridgeLow.y - 0.04, ridgeLow.x + 0.05, ridgeLow.y + 0.03);
      ctx.lineTo(0.1, -0.2);
      ctx.closePath();
    });
  } else if (closure === 'sock') {
    const cuff = () => {
      ctx.moveTo(heelX + 0.02, -back + 0.1);
      ctx.quadraticCurveTo(heelX + 0.04, -back - 0.1, heelX + 0.03, -back - 0.2);
      ctx.quadraticCurveTo(-0.5, -back - 0.27, frontX + 0.04, -front - 0.14);
      ctx.quadraticCurveTo(frontX, -front, 0.0, -front + 0.3);
      ctx.closePath();
    };
    cut(ctx, second.mid, gap, cuff);
    clipped(ctx, cuff, () => stroke(ctx, second.deep, 0.02, () => {
      for (let i = 0; i < 12; i++) {
        ctx.moveTo(heelX + 0.06 + i * 0.06, -back - 0.3);
        ctx.lineTo(heelX + 0.05 + i * 0.062, -back + 0.2);
      }
    }));
  }
  if (heel === 'curve') {
    // Pull loop
    stroke(ctx, gap, 0.085, () => ctx.ellipse(heelX - 0.01, -back + 0.03, 0.06, 0.1, 0.3, 0, TAU));
    stroke(ctx, second.mid, 0.045, () => ctx.ellipse(heelX - 0.01, -back + 0.03, 0.06, 0.1, 0.3, 0, TAU));
  }

  cut(ctx, main.mid, gap, outline);
  clipped(ctx, outline, () => {
    if (kind.printed) drawPrint(shoe);
    if (toe === 'mesh' && px > 40) {
      ctx.fillStyle = main.deep;
      ctx.beginPath();
      for (let row = 0; row < 5; row++) {
        for (let i = 0; i < 10; i++) {
          const [x, y] = [0.3 + (i + (row % 2) * 0.5) * 0.068, -0.29 + row * 0.055];
          ctx.moveTo(x + 0.014, y);
          ctx.arc(x, y, 0.014, 0, TAU);
        }
      }
      ctx.fill();
    }

    // Side panel in the second main tone
    if (!kind.printed) {
      const quarter = () => {
        ctx.moveTo(-1.2, 0.2);
        ctx.lineTo(-1.2, -front - 0.4);
        ctx.lineTo(edgeTop.x + 0.05, -front - 0.3);
        ctx.lineTo(0.3, -0.36);
        ctx.quadraticCurveTo(0.26, -0.2, 0.14, 0.1);
        ctx.closePath();
      };
      if (toe !== 'mesh') {
        paint(ctx, main.light, () => {
          ctx.rect(0.1, -0.6, 1, 0.8);
        });
        paint(ctx, main.mid, quarter);
      }
      seam(shoe, main, () => {
        ctx.moveTo(0.3, -0.34);
        ctx.quadraticCurveTo(0.27, -0.18, 0.16, 0.06);
      }, -0.035, 0);
    }
    if (kind.overlays) {
      const sweep = () => {
        ctx.moveTo(-0.62, 0.1);
        ctx.bezierCurveTo(-0.5, -0.16, -0.24, -0.18, 0.04, -0.36);
        ctx.lineTo(0.2, -0.34);
        ctx.bezierCurveTo(0.04, -0.14, -0.1, -0.08, -0.16, 0.1);
        ctx.closePath();
      };
      paint(ctx, second.mid, sweep);
      seam(shoe, second, () => {
        ctx.moveTo(-0.62, 0.1);
        ctx.bezierCurveTo(-0.5, -0.16, -0.24, -0.18, 0.04, -0.36);
      }, 0.02, 0.03);
      paint(ctx, third.mid, () => {
        ctx.moveTo(-0.02, 0.1);
        ctx.quadraticCurveTo(0.06, -0.12, 0.3, -0.26);
        ctx.lineTo(0.36, -0.2);
        ctx.quadraticCurveTo(0.18, -0.1, 0.14, 0.1);
      });
    } else if (!kind.printed && closure !== 'straps') {
      drawSideMark(shoe, -0.22, high ? -0.24 : -0.2);
    }

    // Toe
    if (toe === 'cap') {
      const cap = () => ctx.ellipse(1.02, 0.06, 0.42, 0.33, 0, Math.PI * 0.9, Math.PI * 1.7);
      paint(ctx, shoe.sole.mid, () => {
        cap();
        ctx.lineTo(1.2, 0.2);
        ctx.closePath();
      });
      seam(shoe, shoe.sole, cap, 0.035, 0.012);
    } else if (toe === 'guard') {
      const guard = () => {
        ctx.moveTo(0.2, 0.06);
        ctx.bezierCurveTo(0.4, -0.12, 0.62, -0.06, 0.72, -0.16);
        ctx.quadraticCurveTo(0.8, -0.24, 0.98, -0.24);
      };
      paint(ctx, second.mid, () => {
        guard();
        ctx.lineTo(1.2, -0.2);
        ctx.lineTo(1.2, 0.2);
        ctx.closePath();
      });
      seam(shoe, second, guard, 0.012, 0.032);
    } else if (toe === 'perforated') {
      const guard = () => {
        ctx.moveTo(0.46, 0.08);
        ctx.quadraticCurveTo(0.5, -0.12, 0.74, -0.14);
        ctx.quadraticCurveTo(0.92, -0.15, 1.1, -0.06);
      };
      paint(ctx, second.mid, () => {
        guard();
        ctx.lineTo(1.2, 0.2);
        ctx.closePath();
      });
      seam(shoe, second, guard, 0.01, 0.03);
      if (px > 40) {
        for (const [x, y] of [[0.46, -0.22], [0.54, -0.235], [0.62, -0.235], [0.7, -0.225], [0.5, -0.175], [0.58, -0.185]]) {
          disc(ctx, main.deep, x, y, 0.015);
        }
      }
    }

    // Heel
    if (heel === 'counter') {
      const counter = () => {
        ctx.moveTo(-0.5, 0.08);
        ctx.quadraticCurveTo(-0.5, -0.24, -0.66, -0.34);
        ctx.quadraticCurveTo(-0.78, -0.4, -1.05, -0.38);
      };
      paint(ctx, second.mid, () => {
        counter();
        ctx.lineTo(-1.2, 0.1);
        ctx.closePath();
      });
      seam(shoe, second, counter, -0.03, 0.02);
      if (!high) {
        paint(ctx, third.mid, () => ctx.rect(-1.1, -back - 0.1, 0.24, 0.2));
      }
    } else if (heel === 'strip') {
      paint(ctx, second.mid, () => {
        ctx.moveTo(-1.1, 0.1);
        ctx.lineTo(-0.82, 0.1);
        ctx.quadraticCurveTo(-0.8, -0.4, heelX + 0.09, -back - 0.1);
        ctx.lineTo(-1.2, -back - 0.1);
      });
      seam(shoe, second, () => {
        ctx.moveTo(-0.82, 0.1);
        ctx.quadraticCurveTo(-0.8, -0.4, heelX + 0.09, -back - 0.1);
      }, -0.025, 0);
    } else if (heel === 'curve') {
      const curve = () => {
        ctx.moveTo(-0.62, 0.1);
        ctx.bezierCurveTo(-0.58, -0.2, -0.74, -0.3, -0.72, -back - 0.05);
      };
      paint(ctx, third.mid, () => {
        curve();
        ctx.lineTo(-1.2, -back - 0.1);
        ctx.lineTo(-1.2, 0.1);
        ctx.closePath();
      });
      seam(shoe, third, curve, -0.028, 0);
    }

    // Eye stay: the band that carries the laces
    if (closure === 'laces') {
      const stay = () => {
        ctx.moveTo(edgeTop.x - 0.15, edgeTop.y - 0.1);
        ctx.quadraticCurveTo(mix(edgeTop.x, edgeLow.x, 0.35) - 0.17, mix(edgeTop.y, edgeLow.y, 0.6), edgeLow.x - 0.1, edgeLow.y + 0.11);
        ctx.quadraticCurveTo(edgeLow.x + 0.06, edgeLow.y + 0.13, edgeLow.x + 0.17, edgeLow.y + 0.02);
      };
      paint(ctx, second.mid, () => {
        stay();
        ctx.lineTo(edgeLow.x + 0.1, edgeLow.y - 0.2);
        ctx.lineTo(edgeTop.x + 0.2, edgeTop.y - 0.3);
        ctx.closePath();
      });
      seam(shoe, second, stay, 0.026, -0.012);
    } else if (closure === 'gore') {
      paint(ctx, third.mid, () => {
        ctx.moveTo(-0.44, -front - 0.1);
        ctx.quadraticCurveTo(-0.32, -0.16, -0.18, -0.17);
        ctx.quadraticCurveTo(-0.06, -0.2, 0.0, -front - 0.1);
      });
      stroke(ctx, third.deep, 0.014, () => {
        for (let i = 0; i < 6; i++) {
          ctx.moveTo(-0.38 + i * 0.055, -front - 0.1);
          ctx.lineTo(-0.3 + i * 0.035, -0.18);
        }
      });
    }

    // Padded collar
    stroke(ctx, lining, 0.12, () => {
      ctx.moveTo(heelX - 0.02, -back - 0.02);
      ctx.quadraticCurveTo(heelX + 0.06, -back - 0.06, heelX + 0.12, -back + 0.01);
      ctx.bezierCurveTo(heelX + 0.26, -back + (high ? 0.1 : 0.17), frontX - 0.2, -front + 0.1, edgeTop.x, edgeTop.y);
    });
    if (kind.ankleStrap) {
      const strap = () => {
        ctx.moveTo(-1.1, -0.72);
        ctx.lineTo(0.2, -0.8);
        ctx.lineTo(0.2, -0.62);
        ctx.lineTo(-1.1, -0.54);
        ctx.closePath();
      };
      cut(ctx, third.mid, main.deep, strap, 0.03);
      seam(shoe, third, () => {
        ctx.moveTo(-1.1, -0.72);
        ctx.lineTo(0.2, -0.8);
      }, 0, 0.03);
    }
    // Round the upper off with a shaded lower edge
    ctx.globalAlpha = 0.28;
    stroke(ctx, main.deep, 0.09, () => {
      ctx.moveTo(-1, 0.02);
      ctx.lineTo(1.05, 0.02);
    });
    ctx.globalAlpha = 1;
  });
  rim(shoe, outline);

  if (closure === 'laces') {
    const count = high ? 6 : 4;
    const eyelet = contrastingColor(second.mid, [lace, gap, second.deep], 1.6);
    for (let i = count - 1; i >= 0; i--) {
      const t = (i + 0.55) / count;
      const bend = 4 * t * (1 - t) * 0.045;
      const [ex, ey] = [mix(edgeTop.x, edgeLow.x, t) - 0.055 - bend, mix(edgeTop.y, edgeLow.y, t) + 0.03 + bend * 0.7];
      const [rx, ry] = [mix(ridgeTop.x, ridgeLow.x, t) - bend * 0.8, mix(ridgeTop.y, ridgeLow.y, t) + bend * 0.6];
      const bar = () => {
        ctx.moveTo(ex, ey);
        ctx.quadraticCurveTo(mix(ex, rx, 0.6), mix(ey, ry, 0.5) - 0.04, rx + 0.01, ry + 0.01);
      };
      stroke(ctx, gap, 0.082, bar);
      stroke(ctx, lace, 0.05, bar);
      if (px > 40) disc(ctx, eyelet, ex - 0.02, ey + 0.012, 0.022);
    }
    if (tied) drawBow(shoe, edgeTop.x + 0.07, edgeTop.y + 0.04, 0.9);
  } else if (closure === 'straps') {
    for (const [y, x0, x1] of [[-0.5, -0.5, 0.13], [-0.33, -0.36, 0.34]]) {
      const strap = () => {
        ctx.moveTo(x0 + 0.05, y + 0.07);
        ctx.quadraticCurveTo(x0 - 0.05, y + 0.12, x0 + 0.02, y + 0.21);
        ctx.quadraticCurveTo(x1 - 0.2, y + 0.2, x1 + 0.02, y + 0.06);
        ctx.quadraticCurveTo(x1 + 0.03, y - 0.05, x1 - 0.09, y - 0.08);
        ctx.quadraticCurveTo(x1 - 0.26, y + 0.05, x0 + 0.05, y + 0.07);
      };
      cut(ctx, second.mid, gap, strap, 0.04);
      seam(shoe, second, () => {
        ctx.moveTo(x0 + 0.05, y + 0.07);
        ctx.quadraticCurveTo(x1 - 0.26, y + 0.05, x1 - 0.09, y - 0.08);
      }, 0, 0.032);
    }
  }
  ctx.restore();
  kind.sole.draw(shoe);
}

/** One shoe from above, toe at y = -1, heel at y = 1. */
function drawTop(shoe: Shoe, kind: Kind) {
  const { ctx, px, main, second, third, sole, gap, lining, lace } = shoe;
  const shape = (grow: number) => () => {
    ctx.moveTo(0.02, -1 - grow);
    ctx.bezierCurveTo(0.3 + grow, -1 - grow, 0.42 + grow, -0.72, 0.38 + grow, -0.42);
    ctx.bezierCurveTo(0.35 + grow, -0.12, 0.27 + grow, 0.12, 0.3 + grow, 0.46);
    ctx.bezierCurveTo(0.33 + grow, 0.86 + grow, 0.16, 1 + grow, 0, 1 + grow);
    ctx.bezierCurveTo(-0.18, 1 + grow, -0.32 - grow, 0.86 + grow, -0.29 - grow, 0.46);
    ctx.bezierCurveTo(-0.26 - grow, 0.1, -0.35 - grow, -0.1, -0.36 - grow, -0.44);
    ctx.bezierCurveTo(-0.38 - grow, -0.8, -0.22 - grow, -1 - grow, 0.02, -1 - grow);
    ctx.closePath();
  };
  cut(ctx, sole.mid, gap, shape(0.065), 0.06);
  const upper = shape(0);
  paint(ctx, main.mid, upper);
  clipped(ctx, upper, () => {
    if (kind.printed) {
      ctx.save();
      ctx.rotate(Math.PI / 2);
      drawPrint(shoe);
      ctx.translate(0, 0.62);
      drawPrint(shoe);
      ctx.restore();
    }
    paint(ctx, kind.toe === 'cap' ? sole.mid : second.mid, () => {
      ctx.moveTo(-0.6, -1.2);
      ctx.lineTo(0.6, -1.2);
      ctx.lineTo(0.6, -0.66);
      ctx.quadraticCurveTo(0.02, kind.toe === 'cap' ? -0.84 : -0.96, -0.6, -0.66);
    });
    seam(shoe, kind.toe === 'cap' ? sole : second, () => {
      ctx.moveTo(-0.6, -0.66);
      ctx.quadraticCurveTo(0.02, kind.toe === 'cap' ? -0.84 : -0.96, 0.6, -0.66);
    }, 0, -0.035);
    // Heel panel
    paint(ctx, second.mid, () => {
      ctx.moveTo(-0.6, 0.62);
      ctx.quadraticCurveTo(0, 1.06, 0.6, 0.62);
      ctx.lineTo(0.6, 1.2);
      ctx.lineTo(-0.6, 1.2);
    });
    // Shadowed flank
    ctx.globalAlpha = 0.3;
    stroke(ctx, main.deep, 0.1, shape(0.01));
    ctx.globalAlpha = 1;
  });
  // Opening with the insole, then the tongue
  const opening = () => {
    ctx.moveTo(0, 0.06);
    ctx.bezierCurveTo(0.23, 0.06, 0.2, 0.3, 0.215, 0.5);
    ctx.bezierCurveTo(0.23, 0.76, 0.12, 0.88, 0, 0.88);
    ctx.bezierCurveTo(-0.12, 0.88, -0.23, 0.76, -0.215, 0.5);
    ctx.bezierCurveTo(-0.2, 0.3, -0.23, 0.06, 0, 0.06);
    ctx.closePath();
  };
  cut(ctx, lining, main.deep, opening, 0.1);
  clipped(ctx, opening, () => {
    paint(ctx, third.light, () => ctx.ellipse(0, 0.62, 0.15, 0.22, 0, 0, TAU));
    if (px > 40) stroke(ctx, third.deep, 0.022, () => ctx.arc(0, 0.64, 0.07, 0, TAU));
  });
  if (kind.closure === 'gore') {
    cut(ctx, main.mid, main.deep, () => {
      ctx.moveTo(-0.2, 0.16);
      ctx.quadraticCurveTo(0, 0.32, 0.2, 0.16);
      ctx.quadraticCurveTo(0.2, -0.04, 0, -0.06);
      ctx.quadraticCurveTo(-0.2, -0.04, -0.2, 0.16);
    }, 0.03);
    for (const side of [-1, 1]) {
      paint(ctx, third.mid, () => {
        ctx.moveTo(side * 0.18, 0.02);
        ctx.lineTo(side * 0.27, 0.0);
        ctx.lineTo(side * 0.26, 0.3);
        ctx.lineTo(side * 0.19, 0.28);
      });
    }
    return;
  }
  cut(ctx, second.mid, main.deep, () => {
    ctx.moveTo(-0.16, -0.56);
    ctx.quadraticCurveTo(0, -0.66, 0.16, -0.56);
    ctx.quadraticCurveTo(0.24, -0.2, 0.25, 0.12);
    ctx.lineTo(-0.25, 0.12);
    ctx.quadraticCurveTo(-0.24, -0.2, -0.16, -0.56);
  }, 0.03);
  cut(ctx, third.mid, second.deep, () => {
    ctx.moveTo(-0.075, -0.48);
    ctx.quadraticCurveTo(0, -0.54, 0.075, -0.48);
    ctx.lineTo(0.13, 0.24);
    ctx.quadraticCurveTo(0, 0.32, -0.13, 0.24);
    ctx.closePath();
  }, 0.03);
  if (kind.closure === 'straps') {
    for (const y of [-0.36, -0.08]) {
      cut(ctx, main.light, gap, () => ctx.roundRect(-0.31, y - 0.09, 0.62, 0.19, 0.05), 0.04);
    }
    return;
  }
  const rows = 5;
  for (let i = 0; i < rows; i++) {
    const y = -0.44 + i * 0.13;
    const w = 0.12 + i * 0.016;
    for (const side of i === rows - 1 ? [0] : [-1, 1]) {
      const bar = () => {
        ctx.moveTo(-side * w || -w, y);
        ctx.lineTo(side * w || w, side === 0 ? y : y + 0.13);
      };
      stroke(ctx, gap, 0.07, bar);
      stroke(ctx, lace, 0.044, bar);
    }
  }
  drawBow(shoe, 0, 0.1, 1);
}

/** Two shoes tied together by their laces, hanging from a peg at (0, 0). */
function drawHanging(shoe: Shoe, kind: Kind, drops: readonly [number, number]) {
  const { ctx, lace, gap } = shoe;
  const lines = [
    { side: -1, drop: drops[0] },
    { side: 1, drop: drops[1] },
  ].sort((a, b) => a.drop - b.drop);
  for (const { side, drop } of lines) {
    ctx.save();
    const [x, y] = [side * 0.07, drop];
    const string = () => {
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(side * 0.02, drop * 0.5, x, y);
      ctx.moveTo(side * 0.03, 0);
      ctx.quadraticCurveTo(side * 0.13, drop * 0.5, x + side * 0.08, y + 0.03);
    };
    stroke(ctx, gap, 0.065, string);
    stroke(ctx, lace, 0.036, string);
    ctx.translate(x, y);
    // The shoe hangs by its top eyelet, toe down and turned outwards.
    ctx.scale(-side, 1);
    ctx.rotate(1.22);
    ctx.translate(0.2, kind.sole.thick + kind.front);
    drawSide(shoe, kind, false);
    ctx.restore();
  }
}

/** Shoe box in front view: `w` by `h`, standing on y = 0, centred on x = 0. */
function drawBox(shoe: Shoe, w: number, h: number, open: boolean, body: Tone, lid: Tone, label: string) {
  const { ctx, gap, px } = shoe;
  const [l, t] = [-w / 2, -h];
  cut(ctx, body.mid, gap, () => ctx.rect(l, t, w, h));
  paint(ctx, body.deep, () => ctx.rect(l, t, w, h * 0.12));
  // Label at one end
  paint(ctx, label, () => ctx.rect(l + w * 0.62, t + h * 0.4, w * 0.3, h * 0.42));
  if (px > 34) {
    const print = contrastingColor(label, [body.deep, gap], 1.8);
    paint(ctx, print, () => {
      for (let i = 0; i < 9; i++) if (i % 4 !== 2) ctx.rect(l + w * 0.65 + i * w * 0.026, t + h * 0.62, w * (i % 3 ? 0.009 : 0.016), h * 0.14);
      ctx.rect(l + w * 0.65, t + h * 0.47, w * 0.16, h * 0.07);
    });
  }
  paint(ctx, body.light, () => ctx.arc(l + w * 0.24, t + h * 0.62, h * 0.16, 0, TAU));
  paint(ctx, lid.mid, () => ctx.arc(l + w * 0.24, t + h * 0.62, h * 0.09, 0, TAU));
  if (!open) cut(ctx, lid.mid, gap, () => ctx.rect(l - 0.03, t - 0.03, w + 0.06, h * 0.26), 0.035);
}

/** Open shoe box with tissue paper and a shoe that looks out of it. The lid leans on the wall behind. */
function drawOpenBox(shoe: Shoe, kind: Kind, body: Tone, lid: Tone, label: string, side: number) {
  const { ctx, gap } = shoe;
  ctx.save();
  ctx.translate(side * 0.12, -0.05);
  ctx.rotate(side * 0.1);
  cut(ctx, lid.deep, gap, () => ctx.rect(-1.1, -1.3, 2.2, 1.2));
  paint(ctx, lid.mid, () => ctx.rect(-1.0, -1.2, 2.0, 1.1));
  ctx.restore();
  ctx.save();
  ctx.translate(0, -0.3);
  ctx.scale(side * 0.86, 0.86);
  ctx.rotate(-0.07);
  drawSide(shoe, kind);
  ctx.restore();
  const tissue = (lift: number, shift: number) => () => {
    ctx.moveTo(-1.02, -0.3);
    ctx.lineTo(-1.02, -0.56 - lift);
    const folds = 9;
    for (let i = 1; i <= folds; i++) {
      const x = -1.02 + (i / folds) * 2.04;
      ctx.quadraticCurveTo(x - 0.11, -0.5 - lift + (i % 3) * 0.03, x, -0.55 - lift - ((i * 5 + shift) % 4) * 0.045);
    }
    ctx.lineTo(1.02, -0.3);
  };
  const paper = lerpColor(label, body.mid, 0.12);
  cut(ctx, lerpColor(paper, body.deep, 0.2), gap, tissue(0.03, 2), 0.03);
  paint(ctx, paper, tissue(-0.05, 0));
  drawBox(shoe, 2.04, 0.5, true, body, lid, label);
}

/** A spare pair of laces on a peg at (0, 0), wound into a hank. */
function drawLaceHank(ctx: Ctx, color: Tone, band: string, gap: string) {
  const loops = () => {
    for (const x of [-0.13, 0, 0.13]) {
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(x * 2.6 - 0.05, 0.2, x * 1.9 - 0.08, 0.62, x, 0.64);
      ctx.bezierCurveTo(x * 1.9 + 0.08, 0.62, x * 2.6 + 0.05, 0.2, 0, 0);
    }
    ctx.moveTo(0.05, 0.3);
    ctx.quadraticCurveTo(0.34, 0.5, 0.28, 0.78);
  };
  stroke(ctx, gap, 0.085, loops);
  stroke(ctx, color.mid, 0.045, loops);
  stroke(ctx, band, 0.03, () => {
    ctx.moveTo(0.285, 0.74);
    ctx.lineTo(0.28, 0.82);
  });
  cut(ctx, band, gap, () => ctx.roundRect(-0.13, 0.25, 0.26, 0.13, 0.04), 0.03);
}

interface Slot {
  kind: 'shoe' | 'pair' | 'box' | 'open' | 'stack' | 'hang';
  x: number;
  w: number;
  random: Rand;
}

// scheme-mode: semantic — bg tints for the strips, shoes and boxes from fgColors
export const sneakerLineup: PatternGenerator = {
  name: 'sneaker-lineup',
  displayName: 'Sneaker Lineup',
  description:
    'Sneakers of many kinds in bold colour blocks: high-tops, runners, slip-ons, platforms and straps with laces, stitched panels and thick soles, in side view and from above, on boxes and hanging by their laces.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shoeSize = getParam(options, paramDefs, 'shoeSize');
    const shoeMix = getParam(options, paramDefs, 'shoeMix');
    const stitching = getParam(options, paramDefs, 'stitching');
    const granularity = getParam(options, paramDefs, 'granularity');
    const places = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = [...new Set(withoutColor(visible.length ? visible : fgColors, bg))];
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.12) : color;
      return { mid, light: lerpColor(mid, pale, 0.4), deep: lerpColor(mid, ink, dark ? 0.6 : 0.36) };
    };
    const dyes = pool.length < 4 ? pool.flatMap((color) => [color, lerpColor(color, bg, 0.34), lerpColor(color, bg, 0.62)]) : pool;
    const tones = dyes.map(tone);
    const paleTone: Tone = { mid: pale, light: pale, deep: lerpColor(pale, ink, 0.28) };
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const wallColors = [...pool].sort((a, b) => chroma(b) - chroma(a));

    const unit = Math.min(width, height) / granularity;
    const base = 0.232 * unit;

    // ── Strips from the centre up and down: tall shelf, floor, low shelf
    const STRIPS = [
      { type: 'shelf', tall: 0.46, size: 1.06 },
      { type: 'floor', tall: 0.4, size: 0.74 },
      { type: 'shelf', tall: 0.36, size: 0.76 },
      { type: 'floor', tall: 0.34, size: 0.63 },
    ] as const;
    const first = places(0);
    const [phase, start] = [Math.floor(first() * 4), first()];
    const stripAt = (row: number) => STRIPS[(((row + phase) % 4) + 4) % 4];
    const rows: { row: number; top: number }[] = [];
    const startTop = height / 2 - start * stripAt(0).tall * unit * 0.6 - 0.18 * unit;
    for (let row = 0, top = startTop; top < height; row++) {
      rows.push({ row, top });
      top += stripAt(row).tall * unit;
    }
    for (let row = -1, top = startTop; top > 0; row--) {
      top -= stripAt(row).tall * unit;
      rows.push({ row, top });
    }
    // Hanging shoes and shadows may reach into the strip below, so go top down.
    rows.sort((a, b) => a.row - b.row);

    for (const { row, top } of rows) {
      const strip = stripAt(row);
      const tall = strip.tall * unit;
      if (top > height || top + tall < 0) continue;
      const own = places(1, row);
      const wallColor = wallColors[(((row * 2 + phase) % wallColors.length) + wallColors.length) % wallColors.length];
      const wallShare = strip.type === 'floor' ? 0.42 : 0.2;
      const wall = lerpColor(bg, wallColor, wallShare);
      const usable = tones.filter((candidate) => contrastRatio(candidate.mid, wall) >= 1.35);
      const palette = usable.length >= 2 ? usable : tones;
      const size = base * strip.size * shoeSize;
      ctx.fillStyle = wall;
      ctx.fillRect(0, top, width, tall + 1);
      const ground = top + tall - (strip.type === 'shelf' ? 0.035 * unit : 0);
      if (strip.type === 'shelf') {
        const board = tone(wallColor);
        ctx.fillStyle = board.mid;
        ctx.fillRect(0, ground, width, 0.035 * unit + 1);
        ctx.fillStyle = board.light;
        ctx.fillRect(0, ground, width, Math.max(1, 0.006 * unit));
        ctx.fillStyle = lerpColor(wall, ink, 0.12);
        ctx.fillRect(0, top, width, 0.018 * unit);
      }

      const slotAt = (i: number): Slot => {
        const random = places(2, row, i);
        const [roll, extra] = [random(), random()];
        if (strip.type === 'floor') return { kind: 'pair', x: 0, w: (1.86 + extra * 0.25) * size, random };
        const kind = roll < 0.34 ? 'shoe' : roll < 0.54 ? 'box' : roll < 0.68 ? 'open' : roll < 0.87 ? 'hang' : 'stack';
        const w = { shoe: 2.3, box: 2.42, open: 2.5, hang: 2.05, stack: 2.0 }[kind] + extra * 0.18;
        return { kind, x: 0, w: w * size, random };
      };
      const slots: Slot[] = [];
      const startX = width / 2 - own() * 2 * size;
      for (let i = 0, x = startX; x < width + 2.4 * size; i++) {
        const slot = slotAt(i);
        slots.push({ ...slot, x: x + slot.w / 2 });
        x += slot.w;
      }
      for (let i = -1, x = startX; x > -2.4 * size; i--) {
        const slot = slotAt(i);
        x -= slot.w;
        slots.push({ ...slot, x: x + slot.w / 2 });
      }

      for (const { kind: slotKind, x, random } of slots) {
        const [kindRoll, facing, a, b, c, d, motif, print, tilt, drop] = Array.from({ length: 10 }, random);
        const kinds = Math.max(2, Math.round(KINDS.length * shoeMix));
        const chosen = Math.floor(kindRoll * kinds);
        const main = pick(palette, a);
        const others = palette.filter((candidate) => candidate !== main && contrastRatio(candidate.mid, main.mid) >= 1.25);
        const second = others.length ? pick(others, b) : { mid: main.light, light: pale, deep: main.deep };
        const rest = others.filter((candidate) => candidate !== second);
        const third = c < 0.3 || rest.length === 0 ? paleTone : pick(rest, c);
        const shoe: Shoe = {
          ctx,
          px: size,
          main,
          second,
          third,
          sole: d < 0.72 ? paleTone : pick(tones, (d - 0.72) / 0.28),
          lace: contrastingColor(second.mid, [pale, bg, ink], 1.7),
          gap: wall,
          lining: lerpColor(contrastingColor(main.mid, [second.deep, ink, bg], 1.5), pale, 0.1),
          stitching,
          motif,
          print,
        };
        const kind = KINDS[chosen];
        const side = facing < 0.5 ? -1 : 1;
        ctx.save();
        if (slotKind === 'pair') {
          ctx.translate(x, top + tall / 2);
          const flip = facing < 0.5 ? 1 : -1;
          ctx.rotate((tilt - 0.5) * 0.16);
          ctx.scale(size * 0.92, size * 0.92 * flip);
          for (const s of [-1, 1]) {
            ctx.save();
            ctx.translate(s * 0.46, s * (drop - 0.5) * 0.12);
            ctx.scale(s, 1);
            drawTop(shoe, kind);
            ctx.restore();
          }
        } else if (slotKind === 'hang') {
          ctx.translate(x, top + 0.03 * unit);
          ctx.scale(size * 0.86, size * 0.86);
          drawHanging(shoe, kind.closure === 'laces' ? kind : KINDS[chosen % 4 === 0 ? 1 : chosen % 4], [0.24 + drop * 0.2, 0.5 - drop * 0.2]);
          paint(ctx, ink, () => ctx.arc(0, 0, 0.055, 0, TAU));
        } else if (slotKind === 'open') {
          ctx.translate(x, ground);
          ctx.scale(size, size);
          drawOpenBox(shoe, kind, pick(palette, tilt), second, pale, side);
        } else {
          if (slotKind === 'shoe' && kind.back < 0.7) {
            ctx.save();
            ctx.translate(x - side * (0.25 + drop * 0.4) * size, top + 0.03 * unit);
            ctx.scale(size, size);
            drawLaceHank(ctx, pick(palette, tilt), contrastingColor(pick(palette, tilt).mid, [third.mid, pale, ink], 1.4), wall);
            disc(ctx, ink, 0, 0, 0.05);
            ctx.restore();
          }
          ctx.translate(x, ground);
          ctx.scale(size, size);
          let lift = 0;
          if (slotKind !== 'shoe') {
            const headroom = (tall - 0.053 * unit) / size;
            const count = slotKind === 'stack' && (kind.back >= 0.7 || headroom > 1.95) ? 2 : 1;
            for (let i = 0; i < count; i++) {
              ctx.save();
              ctx.translate((i ? tilt - 0.5 : 0) * 0.2, -lift);
              const tall1 = 0.5;
              drawBox(shoe, slotKind === 'stack' ? 1.7 : 2.0, tall1, false, i ? second : pick(palette, d), i ? main : third, pale);
              ctx.restore();
              lift += tall1 + 0.05;
            }
          }
          if (slotKind !== 'stack' || kind.back < 0.7) {
            ctx.translate(0, -lift);
            ctx.scale(side * (lift ? 0.88 : 1), lift ? 0.88 : 1);
            drawSide(shoe, kind);
          }
        }
        ctx.restore();
      }
    }
  },
};
