import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'headSize', label: 'Head Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'variety', label: 'Hair and Hat Variety', min: 0.15, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'stage', label: 'Stage Height', min: 0.3, max: 0.56, step: 0.02, defaultValue: 0.44 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function fillPath(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function strokePath(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

// ── One spectator, seen from behind. The middle of the head is (0, 0), a head is about 2 high. ──

interface Look {
  skin: string;
  hair: string;
  coat: string;
  trim: string;
  blush: string;
  dark: string;
  /** Fills a shape and lights its upper edge from the stage. */
  lit: (color: string, trace: Trace) => void;
  /** Lines inside a shape. */
  line: (color: string, width: number, trace: Trace) => void;
  shade: (color: string, amount?: number) => string;
}

/** Back of a skull with a neckline, from ear to ear. */
const cap = (nape: number, wide = 0.86, top = -1.05): Trace => (ctx) => {
  ctx.moveTo(-wide, 0.12);
  ctx.bezierCurveTo(-wide - 0.1, -0.75, -0.55, top, 0, top);
  ctx.bezierCurveTo(0.55, top, wide + 0.1, -0.75, wide, 0.12);
  ctx.bezierCurveTo(wide - 0.05, nape * 0.8, 0.42, nape, 0.3, nape);
  ctx.quadraticCurveTo(0, nape - 0.08, -0.3, nape);
  ctx.bezierCurveTo(-0.42, nape, -wide + 0.05, nape * 0.8, -wide, 0.12);
};

type Style = (ctx: Ctx, look: Look) => void;
const crop: Style = (_, { hair, lit, line, shade }) => {
  lit(hair, cap(0.72));
  line(shade(hair), 0.05, (c) => {
    for (const x of [-0.42, -0.14, 0.14, 0.42]) {
      c.moveTo(x * 0.5, -0.5);
      c.quadraticCurveTo(x * 1.1, 0, x, 0.42);
    }
  });
};
const parting: Style = (_, { hair, lit, line, shade }) => {
  lit(hair, (c) => {
    cap(0.8, 0.9, -1.12)(c);
  });
  line(shade(hair), 0.06, (c) => {
    c.moveTo(-0.2, -1.0);
    c.quadraticCurveTo(-0.3, -0.4, -0.1, 0);
    c.moveTo(-0.2, -1.0);
    c.quadraticCurveTo(0.5, -0.7, 0.62, 0.1);
    c.moveTo(-0.25, -0.9);
    c.quadraticCurveTo(-0.7, -0.5, -0.66, 0.1);
  });
};
const bald: Style = (_, { skin, hair, lit, line, shade }) => {
  lit(skin, oval(0, -0.05, 0.82, 0.98));
  line(shade(skin, -0.35), 0.09, (c) => {
    c.moveTo(-0.42, -0.62);
    c.quadraticCurveTo(-0.1, -0.86, 0.22, -0.78);
  });
  lit(hair, (c) => {
    c.moveTo(-0.9, -0.12);
    c.quadraticCurveTo(0, 0.42, 0.9, -0.12);
    c.bezierCurveTo(0.95, 0.4, 0.6, 0.8, 0.3, 0.78);
    c.quadraticCurveTo(0, 0.7, -0.3, 0.78);
    c.bezierCurveTo(-0.6, 0.8, -0.95, 0.4, -0.9, -0.12);
  });
};
const bun: Style = (_, { hair, trim, lit, line, shade }) => {
  lit(hair, oval(0, -1.2, 0.5, 0.44));
  lit(hair, cap(0.7));
  line(trim, 0.12, (c) => {
    c.moveTo(-0.34, -0.98);
    c.quadraticCurveTo(0, -0.86, 0.34, -0.98);
  });
  line(shade(hair), 0.05, (c) => {
    for (const x of [-0.62, -0.25, 0.25, 0.62]) {
      c.moveTo(x, 0.35);
      c.quadraticCurveTo(x * 1.05, -0.4, x * 0.35, -0.82);
    }
    c.moveTo(-0.3, -1.25);
    c.quadraticCurveTo(0, -1.55, 0.3, -1.2);
    c.moveTo(-0.18, -1.1);
    c.quadraticCurveTo(0.05, -1.3, 0.22, -1.05);
  });
};
const longHair: Style = (_, { hair, lit, line, shade }) => {
  lit(hair, (c) => {
    c.moveTo(0, -1.1);
    c.bezierCurveTo(-0.75, -1.1, -1.0, -0.6, -0.98, 0.1);
    c.bezierCurveTo(-0.97, 0.8, -1.2, 1.4, -1.02, 2.1);
    c.quadraticCurveTo(0, 2.4, 1.02, 2.1);
    c.bezierCurveTo(1.2, 1.4, 0.97, 0.8, 0.98, 0.1);
    c.bezierCurveTo(1.0, -0.6, 0.75, -1.1, 0, -1.1);
  });
  line(shade(hair), 0.055, (c) => {
    for (const x of [-0.72, -0.4, 0, 0.4, 0.72]) {
      c.moveTo(x * 0.25, -0.85);
      c.bezierCurveTo(x, -0.3, x * 0.9, 0.7, x * 1.08, 2.0);
    }
  });
};
const bob: Style = (_, { hair, lit, line, shade }) => {
  lit(hair, (c) => {
    c.moveTo(0, -1.12);
    c.bezierCurveTo(-0.8, -1.12, -1.08, -0.5, -1.1, 0.2);
    c.quadraticCurveTo(-1.12, 0.7, -1.2, 0.98);
    c.quadraticCurveTo(-0.6, 1.16, 0, 1.02);
    c.quadraticCurveTo(0.6, 1.16, 1.2, 0.98);
    c.quadraticCurveTo(1.12, 0.7, 1.1, 0.2);
    c.bezierCurveTo(1.08, -0.5, 0.8, -1.12, 0, -1.12);
  });
  line(shade(hair, -0.25), 0.1, (c) => {
    c.moveTo(-0.82, -0.18);
    c.quadraticCurveTo(0, -0.5, 0.82, -0.18);
  });
  line(shade(hair), 0.05, (c) => {
    for (const x of [-0.7, -0.24, 0.24, 0.7]) {
      c.moveTo(x, 0.1);
      c.lineTo(x * 1.1, 0.95);
    }
  });
};
const curls: Style = (_, { hair, lit, line, shade }) => {
  lit(hair, (c) => {
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * TAU;
      oval(Math.cos(angle) * 0.92, -0.28 + Math.sin(angle) * 0.86, 0.42)(c);
    }
    oval(0, -0.28, 1.05)(c);
  });
  line(shade(hair, -0.2), 0.07, (c) => {
    for (const [x, y] of [[-0.6, -0.8], [0.05, -0.95], [0.62, -0.68], [-0.75, -0.15], [-0.18, -0.38], [0.42, -0.12], [0.85, 0.12], [-0.4, 0.3], [0.1, 0.42]]) {
      c.moveTo(x - 0.15, y + 0.08);
      c.arc(x, y + 0.08, 0.15, Math.PI, Math.PI * 2.1);
    }
  });
};
const ponytail: Style = (_, { hair, trim, lit, line, shade }) => {
  lit(hair, cap(0.68));
  line(shade(hair), 0.05, (c) => {
    for (const x of [-0.7, -0.35, 0.35, 0.7]) {
      c.moveTo(x, 0.2 - Math.abs(x) * 0.6);
      c.quadraticCurveTo(x * 0.5, -0.3, 0, -0.32);
    }
  });
  lit(hair, (c) => {
    c.moveTo(-0.2, -0.38);
    c.bezierCurveTo(-0.62, 0.1, -0.5, 1.1, 0.12, 1.9);
    c.bezierCurveTo(0.6, 1.2, 0.62, 0.1, 0.2, -0.38);
  });
  lit(trim, oval(0, -0.34, 0.25, 0.15));
};
const braids: Style = (_, { hair, trim, lit, line, shade }) => {
  lit(hair, cap(0.72));
  line(shade(hair, 0.4), 0.06, (c) => {
    c.moveTo(0, -1.0);
    c.lineTo(0, 0.6);
  });
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) lit(i % 2 ? shade(hair, 0.14) : hair, oval(side * (0.72 + i * 0.05), 0.5 + i * 0.3, 0.25, 0.2));
    lit(trim, oval(side * 0.94, 1.95, 0.2, 0.13));
    lit(hair, oval(side * 0.96, 2.15, 0.16, 0.2));
  }
};
const beanie: Style = (_, { hair, trim, lit, line, shade }) => {
  lit(hair, cap(0.78, 0.86, -0.6));
  lit(trim, oval(0, -1.32, 0.3));
  lit(trim, (c) => {
    c.moveTo(-0.96, -0.1);
    c.bezierCurveTo(-0.98, -0.9, -0.5, -1.22, 0, -1.22);
    c.bezierCurveTo(0.5, -1.22, 0.98, -0.9, 0.96, -0.1);
  });
  lit(shade(trim, 0.22), (c) => c.roundRect(-1.02, -0.3, 2.04, 0.38, 0.14));
  line(shade(trim, 0.35), 0.05, (c) => {
    for (const x of [-0.6, -0.2, 0.2, 0.6]) {
      c.moveTo(x, -0.36);
      c.quadraticCurveTo(x * 0.95, -0.8, x * 0.5, -1.08);
    }
  });
};
const wideHat: Style = (_, { hair, coat, trim, lit, dark }) => {
  lit(hair, cap(1.15, 0.92, -0.4));
  lit(trim, oval(0, -0.38, 1.75, 0.36));
  lit(trim, (c) => {
    c.moveTo(-0.84, -0.42);
    c.bezierCurveTo(-0.8, -1.3, -0.5, -1.36, 0, -1.3);
    c.bezierCurveTo(0.5, -1.36, 0.8, -1.3, 0.84, -0.42);
    c.quadraticCurveTo(0, -0.2, -0.84, -0.42);
  });
  lit(coat === trim ? dark : coat, (c) => {
    c.moveTo(-0.85, -0.7);
    c.quadraticCurveTo(0, -0.46, 0.85, -0.7);
    c.lineTo(0.86, -0.4);
    c.quadraticCurveTo(0, -0.17, -0.86, -0.4);
  });
};
const topHat: Style = (_, { hair, trim, dark, lit }) => {
  lit(hair, cap(0.75, 0.86, -0.5));
  lit(dark, (c) => {
    c.moveTo(-0.78, -0.45);
    c.lineTo(-0.86, -1.72);
    c.quadraticCurveTo(0, -1.92, 0.86, -1.72);
    c.lineTo(0.78, -0.45);
  });
  lit(trim, (c) => {
    c.moveTo(-0.8, -0.82);
    c.quadraticCurveTo(0, -0.66, 0.8, -0.82);
    c.lineTo(0.78, -0.48);
    c.quadraticCurveTo(0, -0.3, -0.78, -0.48);
  });
  lit(dark, oval(0, -0.42, 1.26, 0.22));
};
const fedora: Style = (_, { hair, trim, dark, lit, shade }) => {
  lit(hair, cap(0.76, 0.86, -0.4));
  lit(trim, (c) => {
    c.moveTo(-0.82, -0.4);
    c.bezierCurveTo(-0.9, -1.1, -0.66, -1.42, -0.3, -1.36);
    c.quadraticCurveTo(0, -1.18, 0.3, -1.36);
    c.bezierCurveTo(0.66, -1.42, 0.9, -1.1, 0.82, -0.4);
  });
  lit(dark, (c) => {
    c.moveTo(-0.86, -0.72);
    c.quadraticCurveTo(0, -0.52, 0.86, -0.72);
    c.lineTo(0.86, -0.42);
    c.quadraticCurveTo(0, -0.22, -0.86, -0.42);
  });
  lit(shade(trim, 0.12), (c) => {
    c.moveTo(-1.32, -0.52);
    c.quadraticCurveTo(0, -0.06, 1.32, -0.52);
    c.quadraticCurveTo(1.1, -0.1, 0, -0.06);
    c.quadraticCurveTo(-1.1, -0.1, -1.32, -0.52);
  });
};
const crest: Style = (_, { skin, hair, trim, lit, shade }) => {
  lit(shade(skin, 0.18), cap(0.7));
  lit(trim === skin ? hair : trim, (c) => {
    c.moveTo(-0.2, 0.62);
    for (let i = 0; i < 6; i++) {
      const y = 0.4 - i * 0.32;
      c.lineTo(-0.34 - (i === 5 ? -0.12 : 0), y - 0.16);
      c.lineTo(-0.2, y - 0.24);
    }
    c.lineTo(0, -1.72);
    for (let i = 5; i >= 0; i--) {
      const y = 0.4 - i * 0.32;
      c.lineTo(0.2, y - 0.24);
      c.lineTo(0.34 - (i === 5 ? 0.12 : 0), y - 0.16);
    }
    c.lineTo(0.2, 0.62);
  });
};
const twoBuns: Style = (_, { hair, lit, line, shade }) => {
  for (const side of [-1, 1]) {
    lit(hair, oval(side * 0.72, -1.0, 0.44));
    line(shade(hair), 0.06, (c) => c.arc(side * 0.72, -1.0, 0.22, 0.4, 5));
  }
  lit(hair, cap(0.7));
  line(shade(hair, 0.4), 0.06, (c) => {
    c.moveTo(0, -1.0);
    c.lineTo(0, 0.58);
  });
};
const headscarf: Style = (_, { trim, lit, line, shade }) => {
  lit(trim, (c) => {
    c.moveTo(0, -1.12);
    c.bezierCurveTo(-0.85, -1.12, -1.08, -0.4, -0.98, 0.3);
    c.bezierCurveTo(-0.92, 0.9, -1.3, 1.3, -1.45, 1.75);
    c.quadraticCurveTo(0, 2.5, 1.45, 1.75);
    c.bezierCurveTo(1.3, 1.3, 0.92, 0.9, 0.98, 0.3);
    c.bezierCurveTo(1.08, -0.4, 0.85, -1.12, 0, -1.12);
  });
  line(shade(trim, 0.26), 0.06, (c) => {
    c.moveTo(-0.7, 0.62);
    c.quadraticCurveTo(0, 1.05, 0.72, 0.55);
    c.moveTo(-0.95, 1.0);
    c.quadraticCurveTo(0, 1.6, 1.0, 0.95);
    c.moveTo(0.5, -0.75);
    c.quadraticCurveTo(0.8, -0.1, 0.55, 0.45);
  });
};
const beret: Style = (_, { hair, trim, lit }) => {
  lit(hair, cap(0.95, 0.94, -0.6));
  lit(trim, (c) => {
    c.moveTo(-0.92, -0.42);
    c.bezierCurveTo(-1.6, -0.9, -0.9, -1.5, 0.1, -1.36);
    c.bezierCurveTo(1.0, -1.3, 1.25, -0.8, 0.92, -0.42);
    c.quadraticCurveTo(0, -0.12, -0.92, -0.42);
  });
  lit(trim, (c) => c.roundRect(0.02, -1.58, 0.12, 0.28, 0.06));
};

/** Plain heads first: a low variety keeps to the start of the list. */
const STYLES: readonly Style[] = [crop, parting, bob, bun, longHair, beanie, curls, wideHat, bald, ponytail, topHat, twoBuns, headscarf, braids, fedora, crest, beret];

function drawShoulders(ctx: Ctx, look: Look, wear: number, turned: boolean) {
  const { coat, trim, skin, lit, line, shade } = look;
  lit(coat, (c) => {
    c.moveTo(-1.62, 3.2);
    c.bezierCurveTo(-1.7, 1.9, -1.3, 1.52, -0.42, 1.24);
    c.lineTo(0.42, 1.24);
    c.bezierCurveTo(1.3, 1.52, 1.7, 1.9, 1.62, 3.2);
  });
  if (wear < 0.3) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-1.6, 3.2);
    ctx.bezierCurveTo(-1.66, 1.9, -1.3, 1.52, -0.42, 1.26);
    ctx.lineTo(0.42, 1.26);
    ctx.bezierCurveTo(1.3, 1.52, 1.66, 1.9, 1.6, 3.2);
    ctx.clip();
    line(contrastingColor(coat, [trim, shade(coat, 0.4)], 1.3), 0.15, (c) => {
      for (let i = 0; i < 4; i++) {
        c.moveTo(-1.8, 2.05 + i * 0.42);
        c.quadraticCurveTo(0, 1.4 + i * 0.42, 1.8, 2.05 + i * 0.42);
      }
    });
    ctx.restore();
  }
  // Neck
  fillPath(ctx, shade(skin, 0.16), (c) => c.roundRect(-0.38, 0.4, 0.76, 1.06, 0.2));
  if (wear > 0.72) lit(trim, (c) => c.roundRect(-0.62, 1.0, 1.24, 0.42, 0.2));
  else if (wear > 0.5) {
    lit(shade(coat, -0.3), (c) => {
      c.moveTo(-0.56, 1.42);
      c.quadraticCurveTo(-0.46, 1.0, -0.3, 1.06);
      c.quadraticCurveTo(0, 1.2, 0.3, 1.06);
      c.quadraticCurveTo(0.46, 1.0, 0.56, 1.42);
      c.quadraticCurveTo(0, 1.6, -0.56, 1.42);
    });
  } else if (!turned) {
    line(shade(coat), 0.07, (c) => {
      c.moveTo(-0.5, 1.3);
      c.quadraticCurveTo(0, 1.56, 0.5, 1.3);
    });
  }
}

/** The one who looks back at us, with a finger on the lips. */
function drawTurned(ctx: Ctx, look: Look, style: number) {
  const { skin, hair, blush, dark, lit, line, shade } = look;
  const feature = contrastingColor(skin, [dark, hair], 2.5);
  lit(hair, style < 0.5 ? oval(0, -0.12, 1.08, 1.12) : (c) => {
    c.moveTo(0, -1.18);
    c.bezierCurveTo(-1.1, -1.18, -1.12, 0, -1.2, 1.3);
    c.quadraticCurveTo(0, 1.8, 1.2, 1.3);
    c.bezierCurveTo(1.12, 0, 1.1, -1.18, 0, -1.18);
  });
  drawShoulders(ctx, look, 0.6, true);
  for (const side of [-1, 1]) fillPath(ctx, shade(skin, 0.1), oval(side * 0.8, 0.08, 0.17, 0.22));
  fillPath(ctx, skin, (c) => {
    c.moveTo(-0.78, -0.3);
    c.bezierCurveTo(-0.84, 0.6, -0.4, 1.02, 0, 1.02);
    c.bezierCurveTo(0.4, 1.02, 0.84, 0.6, 0.78, -0.3);
    c.bezierCurveTo(0.6, -0.95, -0.6, -0.95, -0.78, -0.3);
  });
  fillPath(ctx, hair, (c) => {
    c.moveTo(-0.88, 0.0);
    c.bezierCurveTo(-0.98, -0.8, -0.5, -1.12, 0, -1.1);
    c.bezierCurveTo(0.5, -1.12, 0.98, -0.8, 0.88, 0.0);
    c.quadraticCurveTo(0.72, -0.5, 0.28, -0.58);
    c.quadraticCurveTo(-0.3, -0.52, -0.62, -0.36);
    c.quadraticCurveTo(-0.8, -0.24, -0.88, 0.0);
  });
  const white = shade(skin, -0.8);
  for (const side of [-1, 1]) {
    fillPath(ctx, white, oval(side * 0.34, 0.02, 0.18, 0.15));
    fillPath(ctx, feature, oval(side * 0.34 + 0.03, 0.03, 0.095, 0.115));
    line(feature, 0.06, (c) => {
      c.moveTo(side * 0.34 - 0.19, -0.24 - side * 0.02);
      c.quadraticCurveTo(side * 0.34, -0.36, side * 0.34 + 0.19, -0.24 + side * 0.02);
    });
  }
  line(shade(skin, 0.35), 0.06, (c) => {
    c.moveTo(0.02, 0.1);
    c.quadraticCurveTo(0.12, 0.3, 0, 0.34);
  });
  line(feature, 0.075, (c) => {
    c.moveTo(-0.27, 0.58);
    c.quadraticCurveTo(0.02, 0.78, 0.29, 0.54);
  });
  fillPath(ctx, withAlpha(blush, 0.34), (c) => {
    oval(-0.54, 0.38, 0.15, 0.1)(c);
    oval(0.54, 0.38, 0.15, 0.1)(c);
  });
}

// ── Scenes on the stage. Feet on y = 0, people about 1 high. ───────────────

type Scene = (ctx: Ctx, tone: { a: string; b: string; dark: string; skin: string; pale: string }) => void;

const recital: Scene = (ctx, { a, b, dark, skin, pale }) => {
  // Grand piano, pianist and singer
  fillPath(ctx, dark, (c) => {
    c.moveTo(-1.0, -0.98);
    c.bezierCurveTo(-0.5, -1.2, -0.3, -1.0, 0.16, -0.86);
    c.lineTo(0.12, -0.5);
    c.lineTo(-0.95, -0.52);
  });
  fillPath(ctx, dark, (c) => {
    c.roundRect(-1.05, -0.5, 1.35, 0.17, 0.04);
    for (const x of [-0.92, -0.35, 0.16]) c.rect(x, -0.36, 0.055, 0.36);
  });
  fillPath(ctx, pale, (c) => c.rect(0.14, -0.45, 0.2, 0.04));
  strokePath(ctx, pale, 0.018, (c) => {
    c.moveTo(-0.86, -0.92);
    c.bezierCurveTo(-0.5, -1.07, -0.3, -0.92, 0.06, -0.8);
  });
  fillPath(ctx, dark, (c) => {
    c.rect(0.42, -0.27, 0.28, 0.05);
    c.rect(0.45, -0.27, 0.04, 0.27);
    c.rect(0.63, -0.27, 0.04, 0.27);
  });
  strokePath(ctx, b, 0.13, (c) => {
    c.moveTo(0.56, -0.34);
    c.lineTo(0.53, -0.6);
  });
  strokePath(ctx, b, 0.08, (c) => {
    c.moveTo(0.52, -0.33);
    c.lineTo(0.3, -0.27);
    c.lineTo(0.28, -0.04);
    c.moveTo(0.52, -0.6);
    c.lineTo(0.42, -0.48);
    c.lineTo(0.27, -0.49);
  });
  fillPath(ctx, skin, oval(0.5, -0.79, 0.085, 0.095));
  fillPath(ctx, dark, (c) => c.ellipse(0.515, -0.82, 0.1, 0.09, 0, Math.PI, TAU + 0.6));
  // Singer in a long dress
  strokePath(ctx, skin, 0.055, (c) => {
    c.moveTo(1.25, -0.78);
    c.lineTo(1.05, -0.92);
    c.lineTo(1.0, -1.08);
    c.moveTo(1.38, -0.78);
    c.lineTo(1.56, -0.66);
    c.lineTo(1.7, -0.8);
  });
  fillPath(ctx, a, (c) => {
    c.moveTo(1.21, -0.82);
    c.quadraticCurveTo(1.32, -0.76, 1.43, -0.82);
    c.quadraticCurveTo(1.44, -0.6, 1.4, -0.52);
    c.quadraticCurveTo(1.55, -0.2, 1.66, 0);
    c.lineTo(0.98, 0);
    c.quadraticCurveTo(1.12, -0.2, 1.24, -0.52);
    c.quadraticCurveTo(1.2, -0.6, 1.21, -0.82);
  });
  fillPath(ctx, dark, oval(1.35, -1.0, 0.115, 0.13));
  fillPath(ctx, skin, (c) => {
    c.rect(1.29, -0.9, 0.06, 0.12);
    oval(1.31, -0.98, 0.08, 0.095)(c);
  });
};

const ballet: Scene = (ctx, { a, b, dark, skin, pale }) => {
  // Ballerina on her toes, one leg high behind her
  const dancer = (x: number, dress: string, flip: number) => {
    ctx.save();
    ctx.translate(x, 0);
    ctx.scale(flip, 1);
    strokePath(ctx, pale, 0.065, (c) => {
      c.moveTo(0, -0.55);
      c.lineTo(0.01, -0.28);
      c.lineTo(0, -0.02);
      c.moveTo(-0.02, -0.55);
      c.quadraticCurveTo(-0.3, -0.62, -0.62, -0.86);
    });
    strokePath(ctx, skin, 0.045, (c) => {
      c.moveTo(0.05, -0.82);
      c.quadraticCurveTo(0.3, -0.92, 0.42, -1.16);
      c.moveTo(0.02, -0.82);
      c.quadraticCurveTo(-0.22, -0.86, -0.36, -1.02);
    });
    fillPath(ctx, dress, (c) => {
      c.moveTo(-0.07, -0.86);
      c.lineTo(0.11, -0.86);
      c.lineTo(0.08, -0.62);
      c.quadraticCurveTo(0.36, -0.6, 0.42, -0.5);
      c.quadraticCurveTo(0.2, -0.42, 0, -0.45);
      c.quadraticCurveTo(-0.24, -0.46, -0.4, -0.62);
      c.quadraticCurveTo(-0.2, -0.68, -0.06, -0.63);
    });
    fillPath(ctx, skin, (c) => {
      c.rect(0.01, -0.94, 0.05, 0.1);
      oval(0.05, -1.01, 0.078, 0.092)(c);
    });
    fillPath(ctx, dark, (c) => {
      c.ellipse(0.035, -1.035, 0.088, 0.085, -0.3, Math.PI * 0.8, TAU + 0.1);
      oval(-0.03, -1.13, 0.05)(c);
    });
    ctx.restore();
  };
  dancer(-0.95, b, 1);
  dancer(0.95, b, -1);
  ctx.save();
  ctx.scale(1.25, 1.25);
  dancer(0, a, 1);
  ctx.restore();
};

const serenade: Scene = (ctx, { a, b, dark, skin, pale }) => {
  // Painted moon, a tower with a balcony, and two lovers
  fillPath(ctx, pale, oval(-0.55, -1.35, 0.34));
  fillPath(ctx, a, (c) => {
    c.rect(0.55, -1.55, 0.78, 1.55);
    for (let i = 0; i < 4; i++) c.rect(0.5 + i * 0.245, -1.72, 0.14, 0.2);
  });
  fillPath(ctx, dark, (c) => {
    c.moveTo(0.76, -0.78);
    c.lineTo(0.76, -1.16);
    c.arc(0.94, -1.16, 0.18, Math.PI, 0);
    c.lineTo(1.12, -0.78);
    c.rect(0.86, -0.4, 0.17, 0.4);
  });
  strokePath(ctx, skin, 0.045, (c) => {
    c.moveTo(0.88, -0.88);
    c.quadraticCurveTo(0.74, -0.86, 0.6, -0.96);
  });
  fillPath(ctx, b, (c) => {
    c.moveTo(0.84, -0.78);
    c.quadraticCurveTo(0.84, -1.0, 0.94, -1.0);
    c.quadraticCurveTo(1.04, -1.0, 1.04, -0.78);
  });
  fillPath(ctx, skin, oval(0.93, -1.08, 0.07, 0.08));
  fillPath(ctx, pale, (c) => {
    c.rect(0.5, -0.8, 0.88, 0.06);
    for (let i = 0; i < 6; i++) c.rect(0.54 + i * 0.15, -0.76, 0.045, 0.2);
    c.rect(0.5, -0.58, 0.88, 0.06);
  });
  // Kneeling on one knee with a lute
  strokePath(ctx, dark, 0.085, (c) => {
    c.moveTo(-0.32, -0.32);
    c.lineTo(-0.08, -0.3);
    c.lineTo(-0.07, -0.04);
    c.moveTo(-0.34, -0.32);
    c.lineTo(-0.32, -0.05);
    c.lineTo(-0.58, -0.04);
  });
  strokePath(ctx, b, 0.13, (c) => {
    c.moveTo(-0.34, -0.36);
    c.lineTo(-0.3, -0.62);
  });
  fillPath(ctx, a, oval(-0.12, -0.46, 0.15, 0.115, -0.5));
  strokePath(ctx, a, 0.04, (c) => {
    c.moveTo(-0.04, -0.52);
    c.lineTo(0.22, -0.72);
  });
  strokePath(ctx, b, 0.055, (c) => {
    c.moveTo(-0.3, -0.62);
    c.lineTo(-0.2, -0.46);
    c.lineTo(-0.1, -0.46);
    c.moveTo(-0.28, -0.62);
    c.lineTo(-0.02, -0.68);
    c.lineTo(0.14, -0.66);
  });
  fillPath(ctx, skin, oval(-0.26, -0.8, 0.08, 0.092));
  fillPath(ctx, dark, (c) => {
    c.ellipse(-0.27, -0.84, 0.13, 0.05, -0.3, 0, TAU);
    c.ellipse(-0.28, -0.86, 0.085, 0.08, 0, Math.PI, TAU);
  });
  strokePath(ctx, a, 0.03, (c) => {
    c.moveTo(-0.34, -0.9);
    c.quadraticCurveTo(-0.46, -1.02, -0.56, -0.96);
  });
};
const SCENES = [recital, ballet, serenade];

// scheme-mode: semantic — darkest colour for the hall, lightest for the stage light, palette colours for curtain and clothes
export const theatreAudienceRows: PatternGenerator = {
  name: 'theatre-audience-rows',
  displayName: 'Theatre Audience Rows',
  description:
    'Rows of people seen from behind in a theatre: buns, curls, top hats, braids, berets and bald heads rimmed by the light of the stage, with a red curtain, spotlights and performers ahead, and one person turning round.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const headSize = getParam(options, paramDefs, 'headSize');
    const variety = getParam(options, paramDefs, 'variety');
    const stageShare = getParam(options, paramDefs, 'stage');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    // ── Colours
    const all = [bg, ...fgColors];
    const depth = (color: string) => contrastRatio(color, '#000000');
    const dark = all.reduce((best, color) => (depth(color) < depth(best) ? color : best));
    const light = all.reduce((best, color) => (depth(color) > depth(best) ? color : best));
    const hues = withoutColor(withoutColor(all, dark), light);
    const single = hues.every((color) => color === dark || color === light);
    const cloth = (single ? [0.3, 0.45, 0.6].map((t) => lerpColor(dark, light, t)) : hues).map((color) =>
      contrastRatio(color, dark) < 1.7 ? lerpColor(color, light, 0.3) : color,
    );
    const lamp = single ? light : lerpColor(light, nearestHue(cloth, 46), 0.22);
    const hall = lerpColor(dark, '#000000', depth(dark) > 1.6 ? 0.35 : 0.1);
    const curtain = whole() < 0.6 ? nearestHue(cloth, 358) : pick(cloth, whole());
    const seat = lerpColor(curtain, hall, 0.5);
    const gilt = single ? lerpColor(dark, light, 0.75) : nearestHue(cloth, 44);
    const warm = hasWarmth(all);
    const skins = warm
      ? ['#f2cdac', '#e0ab83', '#c08a60', '#8d5b3e', '#5f3b2a']
      : [0.86, 0.7, 0.56].map((t) => lerpColor(dark, light, t));
    const brown = lerpColor(dark, nearestHue(cloth, 22), warm ? 0.42 : 0.3);
    const hairs = [lerpColor(dark, light, 0.1), brown, lerpColor(brown, nearestHue(cloth, 30), 0.5), lerpColor(gilt, dark, 0.12), lerpColor(dark, light, 0.62), brown, lerpColor(dark, light, 0.16)];

    const { width, height } = enterVisibleFrame(ctx, options);
    const margin = { x: ((oversample - 1) * width) / 2, y: ((oversample - 1) * height) / 2 };
    const short = Math.min(width, height);
    // Grows slower than the control, so a full house stays readable.
    const unit = short / granularity ** 0.75;

    // ── Hall and stage
    const stageH = Math.min(height * stageShare, width * 0.62);
    const floorY = stageH;
    const openW = Math.min(width * 0.86, stageH * 3.6);
    const openX = (width - openW) / 2 + (whole() - 0.5) * Math.min(width * 0.06, width - openW);
    ctx.fillStyle = hall;
    ctx.fillRect(-margin.x, -margin.y, width + margin.x * 2, height + margin.y * 2);
    // Wall panels and lamps beside the stage
    const panelW = stageH * 0.34;
    const wall = lerpColor(hall, curtain, 0.2);
    for (const side of [-1, 1]) {
      const edge = side < 0 ? openX : openX + openW;
      const reach = side < 0 ? openX + margin.x : width + margin.x - edge;
      for (let i = 0; i * panelW < reach + panelW; i++) {
        const x = side < 0 ? edge - (i + 1) * panelW : edge + i * panelW;
        ctx.fillStyle = wall;
        ctx.fillRect(x + panelW * 0.1, -margin.y, panelW * 0.8, margin.y + floorY * 1.02);
        const [lx, ly] = [x + panelW * 0.5, floorY * 0.5];
        const pool = ctx.createRadialGradient(lx, ly, 0, lx, ly, panelW * 0.9);
        pool.addColorStop(0, withAlpha(lamp, 0.5));
        pool.addColorStop(1, withAlpha(lamp, 0));
        ctx.fillStyle = pool;
        ctx.fillRect(x, ly - panelW, panelW, panelW * 2);
        fillPath(ctx, gilt, (c) => c.rect(lx - panelW * 0.02, ly, panelW * 0.04, panelW * 0.2));
        fillPath(ctx, lamp, oval(lx, ly - panelW * 0.03, panelW * 0.07, panelW * 0.1));
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(openX, -margin.y, openW, floorY + margin.y);
    ctx.clip();
    const sky = pick(withoutColor(cloth, curtain), whole());
    const backdrop = lerpColor(sky, dark, 0.42);
    const boards = floorY - stageH * 0.17;
    ctx.fillStyle = backdrop;
    ctx.fillRect(openX, -margin.y, openW, floorY + margin.y);
    ctx.fillStyle = lerpColor(lamp, sky, 0.3);
    ctx.fillRect(openX, boards, openW, floorY - boards);
    const middle = openX + openW * (0.46 + whole() * 0.08);
    // Beams of light that meet on the performers
    const spot = stageH * 0.92;
    const glow = lerpColor(backdrop, lamp, 0.42);
    for (const [from, strength] of [[-0.4, 0.4], [0.4, 0.4], [0, 0.62]]) {
      fillPath(ctx, withAlpha(lamp, strength * 0.62), (c) => {
        const top = middle + from * openW;
        const foot = boards + stageH * 0.07;
        // The same slope above the frame, where an oversampled canvas goes on
        const above = (x: number, end: number) => x + (x - end) * (margin.y / foot);
        c.moveTo(above(top - stageH * 0.05, middle - spot), -margin.y);
        c.lineTo(above(top + stageH * 0.05, middle + spot), -margin.y);
        c.lineTo(middle + spot, foot);
        c.lineTo(middle - spot, foot);
      });
    }
    fillPath(ctx, lerpColor(glow, light, 0.75), oval(middle, boards + stageH * 0.075, spot, stageH * 0.075));
    const scene = pick(SCENES, whole());
    const parts = withoutColor(cloth, sky);
    const [aRoll, bRoll] = [whole(), whole()];
    const a = pick(parts, aRoll);
    const b = pick(withoutColor(parts, a), bRoll);
    ctx.save();
    ctx.translate(middle, boards + stageH * 0.075);
    ctx.scale(stageH * 0.43, stageH * 0.43);
    scene(ctx, { a, b: b === a ? lerpColor(a, dark, 0.4) : b, dark: hall, skin: skins[0], pale: light });
    ctx.restore();

    // ── Curtain: side drapes tied back, and a swagged pelmet
    const folds = (x0: number, x1: number, count: number, trace: Trace) => {
      ctx.save();
      ctx.beginPath();
      trace(ctx);
      ctx.fillStyle = curtain;
      ctx.fill();
      ctx.clip();
      const w = (x1 - x0) / count;
      for (let i = 0; i < count; i++) {
        ctx.fillStyle = lerpColor(curtain, hall, 0.42);
        ctx.fillRect(x0 + i * w, -margin.y, w * 0.3, floorY * 1.2 + margin.y);
        ctx.fillStyle = lerpColor(curtain, lamp, 0.24);
        ctx.fillRect(x0 + (i + 0.58) * w, -margin.y, w * 0.16, floorY * 1.2 + margin.y);
      }
      ctx.restore();
    };
    const drape = Math.min(openW * 0.2, stageH * 0.62);
    const tie = floorY * 0.66;
    for (const side of [-1, 1]) {
      const edge = side < 0 ? openX : openX + openW;
      const at = (share: number) => edge - side * drape * share;
      const trace: Trace = (c) => {
        c.moveTo(edge, -margin.y);
        c.lineTo(at(1.25), -margin.y);
        c.lineTo(at(1.25), 0);
        c.bezierCurveTo(at(1.15), tie * 0.6, at(0.85), tie * 0.86, at(0.42), tie);
        c.bezierCurveTo(at(0.6), tie + stageH * 0.1, at(0.62), floorY * 0.9, at(0.6), floorY);
        c.lineTo(edge, floorY);
      };
      folds(Math.min(edge, at(1.3)), Math.max(edge, at(1.3)), 7, trace);
      strokePath(ctx, gilt, stageH * 0.03, (c) => {
        c.moveTo(edge, tie - stageH * 0.03);
        c.quadraticCurveTo(at(0.2), tie + stageH * 0.03, at(0.44), tie);
      });
      fillPath(ctx, gilt, oval(at(0.34), tie + stageH * 0.05, stageH * 0.022, stageH * 0.05));
    }
    const swags = Math.max(3, Math.round(openW / (stageH * 0.55)));
    const swagW = openW / swags;
    for (let i = 0; i < swags; i++) {
      const x = openX + i * swagW;
      const drop = stageH * 0.19;
      const bow: Trace = (c) => {
        c.moveTo(x, -margin.y);
        c.lineTo(x + swagW, -margin.y);
        c.lineTo(x + swagW, stageH * 0.05);
        c.quadraticCurveTo(x + swagW / 2, drop * 1.7, x, stageH * 0.05);
      };
      fillPath(ctx, curtain, bow);
      strokePath(ctx, lerpColor(curtain, hall, 0.42), stageH * 0.012, (c) => {
        for (const k of [0.3, 0.75, 1.2]) {
          c.moveTo(x + swagW * 0.03, 0);
          c.quadraticCurveTo(x + swagW / 2, drop * k, x + swagW * 0.97, 0);
        }
      });
      strokePath(ctx, gilt, stageH * 0.022, (c) => {
        c.moveTo(x, stageH * 0.05);
        c.quadraticCurveTo(x + swagW / 2, drop * 1.7, x + swagW, stageH * 0.05);
      });
    }
    ctx.restore();
    // Gilded frame and the edge of the stage with its footlights
    ctx.fillStyle = gilt;
    const frame = stageH * 0.035;
    ctx.fillRect(openX - frame, -margin.y, frame, floorY + margin.y);
    ctx.fillRect(openX + openW, -margin.y, frame, floorY + margin.y);
    ctx.fillStyle = lerpColor(hall, gilt, 0.35);
    ctx.fillRect(-margin.x, floorY, width + margin.x * 2, stageH * 0.12);
    ctx.fillStyle = gilt;
    ctx.fillRect(-margin.x, floorY, width + margin.x * 2, stageH * 0.02);
    const feet = stageH * 0.14;
    for (let i = Math.ceil((openX - middle) / feet); middle + i * feet < openX + openW; i++) {
      const x = middle + i * feet;
      const pool = ctx.createRadialGradient(x, floorY, 0, x, floorY, feet * 0.6);
      pool.addColorStop(0, withAlpha(light, 0.8));
      pool.addColorStop(1, withAlpha(light, 0));
      ctx.fillStyle = pool;
      ctx.fillRect(x - feet, floorY - feet * 0.5, feet * 2, feet * 0.55);
      fillPath(ctx, light, (c) => c.arc(x, floorY + stageH * 0.005, feet * 0.2, Math.PI, TAU));
    }

    // ── Rows, planned from the front one up. `near` is 0 at the stage and 1 in front.
    const frontR = 0.118 * unit * headSize;
    const lastY = floorY + stageH * 0.05;
    const front = height + frontR * 0.15;
    const radius = (y: number) => frontR * (0.36 + 0.64 * Math.max(0, Math.min(1.4, (y - lastY) / Math.max(1, height - lastY))));
    const rows: { y: number; r: number }[] = [];
    for (let y = front + frontR * 1.75; y > front; y += -frontR * 1.75) rows.push({ y, r: radius(y) });
    for (let y = front; y - radius(y) * 0.9 > lastY && rows.length < 400; y -= radius(y) * 1.62) rows.push({ y, r: radius(y) });
    const turnedRow = rows.length > 3 ? 2 : 1;
    const turnedAt = Math.round((whole() - 0.5) * 2.4);
    let turnedX = Infinity;

    for (let index = rows.length - 1; index >= 0; index--) {
      const { y, r } = rows[index];
      const near = Math.min(1, r / frontR);
      const pitch = r * 2.62;
      const slide = (index % 2) * 0.5 + (place(0, index)() - 0.5) * 0.2;
      const rim = lerpColor(lamp, curtain, 0.12 + near * 0.12);
      const thick = 0.085 + 0.035 * (1 - near);
      const dim = 0.12 + near * 0.16;
      const count = Math.ceil((width / 2 + margin.x) / pitch) + 1;
      const detailed = r > 7;
      const spots = Array.from({ length: count * 2 + 1 }, (_, i) => i - count);
      for (const i of spots) {
        const own = place(1, index, i);
        const [dx, dy, styleRoll, skinRoll, hairRoll, coatRoll, trimRoll, wear, tilt, grow, there] = Array.from({ length: 11 }, own);
        const turned = index === turnedRow && i === turnedAt;
        const x = width / 2 + (i + slide + (dx - 0.5) * 0.18) * pitch;
        if (turned) turnedX = x;
        const size = r * (0.9 + grow * 0.2);
        const top = y + (dy - 0.5) * r * 0.34;
        const coat = lerpColor(pick(cloth, coatRoll), hall, dim);
        const trim = lerpColor(contrastingColor(pick(cloth, coatRoll), [pick(cloth, trimRoll), ...withoutColor(cloth, pick(cloth, coatRoll)), light], 1.35), hall, dim * 0.7);
        const shade = (color: string, amount = 0.3) => lerpColor(color, amount > 0 ? hall : light, Math.abs(amount));
        const look: Look = {
          skin: turned ? pick(skins.slice(0, 3), skinRoll) : lerpColor(pick(skins, skinRoll), hall, dim * 1.1),
          hair: pick(hairs, hairRoll),
          coat,
          trim,
          blush: nearestHue(cloth, 4),
          dark: lerpColor(hall, dark, 0.6),
          lit: (color, trace) => {
            ctx.save();
            ctx.translate(0, -thick);
            fillPath(ctx, rim, trace);
            ctx.restore();
            fillPath(ctx, color, trace);
          },
          line: (color, w, trace) => {
            if (detailed) strokePath(ctx, color, w, trace);
          },
          shade,
        };
        if (there > 0.95 && !turned) continue;
        ctx.save();
        ctx.translate(x, top);
        ctx.scale(size, size);
        ctx.rotate((tilt - 0.5) * 0.12);
        if (turned) drawTurned(ctx, look, styleRoll);
        else {
          const free = STYLES[Math.floor(styleRoll * Math.max(2, Math.round(STYLES.length * variety)))];
          // Nobody with a hat sits in front of the face that looks back.
          const style = index === turnedRow - 1 && Math.abs(x - turnedX) < pitch ? (styleRoll < 0.5 ? crop : bald) : free;
          drawShoulders(ctx, look, wear, false);
          for (const side of [-1, 1]) fillPath(ctx, shade(look.skin, 0.1), oval(side * 0.84, 0.1, 0.16, 0.22));
          style(ctx, look);
        }
        ctx.restore();
      }
      // Seat backs in front of the shoulders
      for (const i of spots) {
        const x = width / 2 + (i + slide) * pitch;
        const seatTrace: Trace = (c) => {
          c.moveTo(x - pitch * 0.47, y + r * 5);
          c.lineTo(x - pitch * 0.47, y + r * 2.45);
          c.quadraticCurveTo(x - pitch * 0.46, y + r * 2.1, x - pitch * 0.3, y + r * 2.02);
          c.quadraticCurveTo(x, y + r * 1.9, x + pitch * 0.3, y + r * 2.02);
          c.quadraticCurveTo(x + pitch * 0.46, y + r * 2.1, x + pitch * 0.47, y + r * 2.45);
          c.lineTo(x + pitch * 0.47, y + r * 5);
        };
        ctx.save();
        ctx.translate(0, -r * 0.07);
        fillPath(ctx, lerpColor(seat, rim, 0.55), seatTrace);
        ctx.restore();
        fillPath(ctx, lerpColor(seat, hall, 0.12 + near * 0.2), seatTrace);
      }
    }
    ctx.restore();
  },
};
