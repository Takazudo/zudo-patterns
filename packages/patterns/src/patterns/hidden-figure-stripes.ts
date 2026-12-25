import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createRandom, getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkRand, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'relief', label: 'Relief', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'figures', label: 'Figures (few to many)', min: 0.45, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
const mod = (value: number, by: number) => ((value % by) + by) % by;
/** Distance between two stripes, as a share of the canvas's short side. */
const PERIOD = 0.0265;
/** Closer stripes than this many pixels blur into a grey. */
const MIN_PERIOD = 5;

// ── Solid figures ───────────────────────────────────────────────────────────

/** A rounded solid that lies on the picture plane. Its height falls from the middle to the rim. */
interface Solid {
  /** Bounding circle */
  x: number;
  y: number;
  reach: number;
  thick: number;
  /** 1 on the axis, 0 on the rim, negative outside, times the thickness */
  height: (x: number, y: number) => number;
}

/** Tapered bar with round ends. */
function bar(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number): Solid {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const square = dx * dx + dy * dy || 1e-9;
  return {
    x: (x1 + x2) / 2,
    y: (y1 + y2) / 2,
    reach: Math.sqrt(square) / 2 + Math.max(r1, r2) * 1.25,
    thick: Math.max(r1, r2),
    height(x, y) {
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / square));
      const [ax, ay] = [x - x1 - dx * t, y - y1 - dy * t];
      const r = r1 + (r2 - r1) * t;
      return r - (ax * ax + ay * ay) / r;
    },
  };
}

function egg(cx: number, cy: number, rx: number, ry: number, turn = 0): Solid {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const thick = Math.min(rx, ry);
  return {
    x: cx,
    y: cy,
    reach: Math.max(rx, ry) * 1.25,
    thick,
    height(x, y) {
      const [dx, dy] = [x - cx, y - cy];
      const u = (dx * cos + dy * sin) / rx;
      const v = (dy * cos - dx * sin) / ry;
      return thick * (1 - u * u - v * v);
    },
  };
}

/** Bars joined end to end through `[x, y, radius]` points. */
const chain = (...points: [number, number, number][]): Solid[] => points.slice(1).map((to, i) => bar(...points[i], ...to));

/** The same solids on both sides of the vertical axis. */
const pair = (build: (side: number) => Solid | Solid[]): Solid[] => [-1, 1].flatMap((side) => build(side));

/** Solids that melt into each other. A later layer covers the layers before it. */
interface Layer {
  solids: Solid[];
  /** Soft hills (positive) and dents (negative) on the layer, as shares of the solid's thickness */
  bumps?: [Solid, number][];
}

interface Figure {
  layers: Layer[];
  /** Small places where the stripes grow together: `[x, y, radius]` */
  eyes?: [number, number, number][];
}

const dent = (solid: Solid, depth: number): [Solid, number] => [solid, -depth];
const hill = (solid: Solid, height: number): [Solid, number] => [solid, height];

const elephant: Figure = {
  layers: [
    { solids: [bar(-0.26, 0.3, 0.17, -0.34, 0.86, 0.13), bar(0.42, 0.3, 0.17, 0.36, 0.86, 0.13), ...chain([0.84, -0.1, 0.05], [0.98, 0.12, 0.04], [0.96, 0.42, 0.055])] },
    {
      solids: [
        egg(0.26, -0.06, 0.7, 0.5),
        egg(-0.5, -0.3, 0.37, 0.37),
        ...chain([-0.68, -0.2, 0.2], [-0.86, 0.12, 0.15], [-0.92, 0.42, 0.115], [-0.84, 0.68, 0.09], [-0.64, 0.74, 0.075], [-0.54, 0.62, 0.065]),
        bar(-0.02, 0.25, 0.21, -0.04, 0.86, 0.165),
        bar(0.7, 0.15, 0.22, 0.7, 0.86, 0.165),
      ],
    },
    { solids: chain([-0.62, 0.02, 0.065], [-0.66, 0.2, 0.055], [-0.78, 0.33, 0.03]) },
    { solids: [egg(-0.18, -0.26, 0.29, 0.4, 0.22), egg(-0.1, 0.0, 0.17, 0.2)] },
  ],
  eyes: [[-0.6, -0.36, 0.05]],
};

const hand: Figure = {
  layers: [
    {
      solids: [
        egg(0.02, 0.36, 0.38, 0.36),
        bar(0.02, 0.55, 0.27, 0.02, 1.0, 0.24),
        bar(-0.24, 0.2, 0.125, -0.44, -0.46, 0.095),
        bar(-0.07, 0.1, 0.135, -0.14, -0.8, 0.105),
        bar(0.12, 0.1, 0.135, 0.17, -0.74, 0.105),
        bar(0.3, 0.22, 0.12, 0.46, -0.4, 0.09),
        ...chain([-0.2, 0.55, 0.18], [-0.56, 0.32, 0.13], [-0.8, 0.02, 0.1]),
      ],
      bumps: [
        hill(egg(-0.18, 0.5, 0.2, 0.26, -0.5), 0.4),
        hill(egg(0.24, 0.52, 0.15, 0.26, 0.2), 0.4),
        dent(egg(0.04, 0.38, 0.16, 0.2), 0.5),
      ],
    },
  ],
};

const whale: Figure = {
  layers: [
    { solids: [...chain([-0.42, -0.42, 0.05], [-0.46, -0.66, 0.06], [-0.64, -0.78, 0.07]), ...chain([-0.38, -0.42, 0.05], [-0.32, -0.68, 0.06], [-0.13, -0.77, 0.07])] },
    {
      solids: [
        egg(-0.36, 0.08, 0.62, 0.46),
        bar(-0.1, 0.08, 0.42, 0.52, -0.02, 0.2),
        bar(0.52, -0.02, 0.2, 0.84, -0.3, 0.1),
        ...chain([0.82, -0.28, 0.1], [0.7, -0.52, 0.11], [0.5, -0.62, 0.05]),
        ...chain([0.82, -0.28, 0.1], [1.0, -0.46, 0.11], [1.02, -0.7, 0.05]),
      ],
    },
    { solids: [egg(-0.46, 0.33, 0.44, 0.2, 0.02)], bumps: [0.22, 0.32, 0.42].map((y) => dent(bar(-0.82, y, 0.03, -0.12, y, 0.03), 0.6)) },
    { solids: chain([-0.08, 0.32, 0.13], [0.1, 0.52, 0.12], [0.3, 0.6, 0.05]) },
  ],
  eyes: [[-0.7, 0.03, 0.055]],
};

const face: Figure = {
  layers: [
    { solids: [egg(0, -0.18, 0.84, 0.8), ...pair((s) => bar(s * 0.66, -0.1, 0.22, s * 0.68, 0.62, 0.17))] },
    {
      solids: [egg(0, 0.06, 0.6, 0.82), bar(0, 0.6, 0.26, 0, 0.98, 0.26)],
      bumps: [
        hill(bar(0, -0.34, 0.1, 0, 0.12, 0.19), 1.15),
        ...pair((s) => egg(s * 0.1, 0.17, 0.11, 0.1)).map((solid) => hill(solid, 0.55)),
        ...pair((s) => bar(s * 0.14, -0.36, 0.09, s * 0.42, -0.32, 0.08)).map((solid) => hill(solid, 0.75)),
        ...pair((s) => egg(s * 0.27, -0.13, 0.22, 0.15)).map((solid) => dent(solid, 0.6)),
        ...pair((s) => egg(s * 0.35, 0.2, 0.2, 0.2)).map((solid) => hill(solid, 0.35)),
        hill(egg(0, 0.76, 0.18, 0.13), 0.6),
      ],
    },
    { solids: [...pair((s) => egg(s * 0.27, -0.13, 0.17, 0.09, s * 0.06)), egg(0, 0.53, 0.19, 0.09)] },
    { solids: pair((s) => bar(s * 0.07, 0.42, 0.075, s * 0.22, 0.47, 0.025)) },
  ],
  eyes: [[-0.27, -0.13, 0.075], [0.27, -0.13, 0.075]],
};

const cat: Figure = {
  layers: [
    { solids: chain([0.3, 0.86, 0.12], [0.72, 0.84, 0.11], [0.92, 0.56, 0.1], [0.8, 0.26, 0.09], [0.92, 0.04, 0.07]) },
    { solids: [egg(0, 0.45, 0.5, 0.52), bar(0, 0, 0.26, 0, 0.4, 0.4)] },
    { solids: pair((s) => egg(s * 0.36, 0.74, 0.25, 0.24)) },
    { solids: pair((s) => [bar(s * 0.13, 0.34, 0.13, s * 0.14, 0.86, 0.12), egg(s * 0.15, 0.92, 0.15, 0.09)]) },
    {
      solids: [egg(0, -0.4, 0.47, 0.37), ...pair((s) => bar(s * 0.28, -0.6, 0.17, s * 0.42, -0.96, 0.03))],
      bumps: [...pair((s) => egg(s * 0.1, -0.25, 0.14, 0.11)).map((solid) => hill(solid, 0.7)), ...pair((s) => bar(s * 0.29, -0.66, 0.08, s * 0.37, -0.84, 0.02)).map((solid) => dent(solid, 0.7))],
    },
  ],
  eyes: [[-0.2, -0.42, 0.08], [0.2, -0.42, 0.08], [0, -0.31, 0.045]],
};

const owl: Figure = {
  layers: [
    { solids: pair((s) => egg(s * 0.2, 0.94, 0.17, 0.08)) },
    {
      solids: [egg(0, 0.2, 0.6, 0.74), egg(0, -0.36, 0.56, 0.42), ...pair((s) => bar(s * 0.34, -0.6, 0.18, s * 0.52, -0.94, 0.03))],
      bumps: [0.24, 0.44, 0.64].flatMap((y, row) => [-1, 0, 1].map((i) => hill(egg((i + (row % 2) * 0.5) * 0.21, y, 0.12, 0.11), 0.5))),
    },
    { solids: pair((s) => [bar(s * 0.5, 0.06, 0.2, s * 0.5, 0.46, 0.17), bar(s * 0.5, 0.46, 0.17, s * 0.34, 0.86, 0.04)]) },
    { solids: pair((s) => egg(s * 0.245, -0.34, 0.28, 0.28)), bumps: pair((s) => egg(s * 0.245, -0.34, 0.24, 0.24)).map((solid) => dent(solid, 0.75)) },
    { solids: [bar(0, -0.24, 0.09, 0, -0.03, 0.02)] },
  ],
  eyes: [[-0.245, -0.34, 0.12], [0.245, -0.34, 0.12]],
};

const turtle: Figure = {
  layers: [
    {
      solids: [
        ...pair((s) => chain([s * 0.4, -0.42, 0.17], [s * 0.74, -0.6, 0.15], [s * 0.96, -0.36, 0.06])),
        ...pair((s) => bar(s * 0.4, 0.48, 0.15, s * 0.68, 0.8, 0.1)),
        bar(0, 0.7, 0.08, 0, 0.98, 0.03),
      ],
    },
    { solids: [bar(0, -0.6, 0.15, 0, -0.84, 0.18)] },
    {
      solids: [egg(0, 0.05, 0.62, 0.72)],
      bumps: [
        ...[-0.36, 0.05, 0.46].map((y) => hill(egg(0, y, 0.21, 0.2), 0.55)),
        ...pair((s) => [-0.18, 0.28].map((y) => egg(s * 0.35, y, 0.18, 0.21))).map((solid) => hill(solid, 0.5)),
      ],
    },
  ],
  eyes: [[-0.09, -0.9, 0.045], [0.09, -0.9, 0.045]],
};

const rabbit: Figure = {
  layers: [
    { solids: [bar(-0.34, -0.36, 0.11, -0.36, -0.94, 0.09), egg(0.78, 0.52, 0.17, 0.17), bar(-0.12, 0.5, 0.12, -0.26, 0.9, 0.09)] },
    { solids: [egg(0.24, 0.36, 0.55, 0.48), bar(-0.3, 0.0, 0.22, 0, 0.3, 0.38), bar(-0.2, 0.42, 0.15, -0.4, 0.88, 0.1)] },
    { solids: [egg(0.42, 0.5, 0.33, 0.37, 0.2), bar(0.2, 0.9, 0.1, 0.56, 0.86, 0.13)] },
    { solids: [egg(-0.46, -0.14, 0.33, 0.27, -0.25), egg(-0.68, -0.06, 0.15, 0.13)], bumps: [hill(egg(-0.42, -0.02, 0.15, 0.13), 0.4)] },
    { solids: [bar(-0.3, -0.32, 0.11, -0.04, -0.9, 0.11)], bumps: [dent(bar(-0.24, -0.42, 0.05, -0.05, -0.86, 0.06), 0.8)] },
  ],
  eyes: [[-0.5, -0.2, 0.065]],
};

const swan: Figure = {
  layers: [
    { solids: [egg(0.16, 0.4, 0.72, 0.36), bar(0.7, 0.3, 0.16, 1.0, 0.06, 0.03), ...chain([-0.38, 0.4, 0.24], [-0.6, 0.1, 0.16], [-0.6, -0.22, 0.13], [-0.4, -0.48, 0.12], [-0.38, -0.66, 0.13])] },
    { solids: [bar(-0.56, -0.62, 0.08, -0.82, -0.48, 0.03)] },
    { solids: [egg(-0.46, -0.68, 0.2, 0.15, -0.25)] },
    {
      solids: [egg(0.24, 0.26, 0.48, 0.3, -0.24), bar(0.4, 0.2, 0.2, 0.9, -0.14, 0.05)],
      bumps: [0, 1, 2].map((i) => dent(bar(0.06 + i * 0.16, 0.44 - i * 0.03, 0.035, 0.48 + i * 0.14, 0.12 - i * 0.06, 0.035), 1.1)),
    },
  ],
  eyes: [[-0.5, -0.7, 0.04]],
};

const snail: Figure = {
  layers: [
    { solids: [...chain([-0.62, 0.2, 0.05], [-0.72, -0.2, 0.04], [-0.76, -0.34, 0.07]), ...chain([-0.5, 0.2, 0.05], [-0.46, -0.16, 0.04], [-0.44, -0.3, 0.07])] },
    { solids: [...chain([-0.58, 0.28, 0.19], [-0.42, 0.62, 0.2], [0.2, 0.74, 0.18], [0.92, 0.86, 0.05])] },
    {
      solids: [egg(0.22, 0.08, 0.64, 0.62)],
    },
    { solids: [egg(0.13, 0.14, 0.45, 0.44)] },
    { solids: [egg(0.19, 0.07, 0.29, 0.28)] },
    { solids: [egg(0.14, 0.11, 0.15, 0.145)],
    },
  ],
  eyes: [[-0.7, 0.24, 0.045]],
};

const butterfly: Figure = {
  layers: [
    { solids: pair((s) => chain([s * 0.04, -0.4, 0.03], [s * 0.18, -0.74, 0.025], [s * 0.3, -0.86, 0.05])) },
    { solids: pair((s) => [bar(s * 0.12, 0.12, 0.12, s * 0.46, 0.46, 0.3), bar(s * 0.5, 0.6, 0.18, s * 0.56, 0.86, 0.06)]), bumps: pair((s) => egg(s * 0.46, 0.48, 0.15, 0.15)).map((solid) => dent(solid, 0.7)) },
    { solids: pair((s) => [bar(s * 0.1, -0.06, 0.12, s * 0.6, -0.4, 0.36), bar(s * 0.7, -0.5, 0.28, s * 0.86, -0.68, 0.14)]), bumps: pair((s) => egg(s * 0.62, -0.42, 0.18, 0.18)).map((solid) => dent(solid, 0.7)) },
    { solids: [bar(0, -0.34, 0.1, 0, 0.5, 0.05), egg(0, -0.42, 0.12, 0.12)] },
  ],
  eyes: [[-0.62, -0.42, 0.08], [0.62, -0.42, 0.08], [-0.46, 0.48, 0.06], [0.46, 0.48, 0.06]],
};

const octopus: Figure = {
  layers: [
    {
      solids: pair((s) => [
        ...chain([s * 0.3, 0.2, 0.14], [s * 0.62, 0.12, 0.12], [s * 0.86, -0.1, 0.09], [s * 0.8, -0.32, 0.07], [s * 0.64, -0.3, 0.045]),
        ...chain([s * 0.1, 0.3, 0.13], [s * 0.18, 0.62, 0.11], [s * 0.06, 0.9, 0.07], [s * 0.2, 0.98, 0.045]),
      ]),
    },
    {
      solids: [
        egg(0, -0.42, 0.44, 0.5),
        bar(0, -0.1, 0.32, 0, 0.16, 0.34),
        ...pair((s) => chain([s * 0.2, 0.22, 0.16], [s * 0.5, 0.4, 0.13], [s * 0.72, 0.66, 0.1], [s * 0.94, 0.68, 0.07], [s * 0.98, 0.5, 0.045])),
      ],
    },
    { solids: pair((s) => egg(s * 0.19, -0.04, 0.14, 0.14)) },
  ],
  eyes: [[-0.19, -0.03, 0.075], [0.19, -0.03, 0.075]],
};

const HEROES: readonly Figure[] = [elephant, hand, whale, face, cat, owl, turtle, rabbit, swan, snail, butterfly, octopus];

const fish: Figure = {
  layers: [
    { solids: [bar(0.5, 0, 0.12, 0.92, -0.42, 0.1), bar(0.5, 0, 0.12, 0.92, 0.42, 0.1), bar(-0.2, -0.4, 0.14, 0.24, -0.56, 0.06)] },
    { solids: [egg(-0.18, 0, 0.72, 0.5)], bumps: [dent(bar(-0.36, -0.34, 0.06, -0.36, 0.34, 0.06), 0.8)] },
  ],
  eyes: [[-0.62, -0.1, 0.1]],
};
const crescent: Figure = {
  layers: [{ solids: Array.from({ length: 9 }, (_, i) => {
    const at = (k: number): [number, number, number] => [0.24 - Math.cos((k / 9 - 0.5) * 3.5) * 0.76, Math.sin((k / 9 - 0.5) * 3.5) * 0.76, 0.08 + 0.26 * Math.sin((k / 9) * Math.PI)];
    return bar(...at(i), ...at(i + 1));
  }) }],
};
const starfish: Figure = {
  layers: [{ solids: Array.from({ length: 5 }, (_, i) => bar(0, 0, 0.36, Math.sin((i * TAU) / 5) * 0.84, -Math.cos((i * TAU) / 5) * 0.84, 0.09)) }],
};
const heart: Figure = { layers: [{ solids: pair((s) => bar(s * 0.4, -0.32, 0.44, 0, 0.7, 0.1)) }] };
const bird: Figure = {
  layers: [
    { solids: [bar(0.5, 0.2, 0.14, 1.0, 0.0, 0.06), bar(-0.66, -0.36, 0.08, -0.94, -0.3, 0.02)] },
    { solids: [egg(0.06, 0.18, 0.62, 0.44, 0.12), egg(-0.44, -0.34, 0.32, 0.3)] },
    { solids: [bar(-0.02, 0.1, 0.26, 0.62, 0.26, 0.05)] },
  ],
  eyes: [[-0.52, -0.4, 0.08]],
};
const shell: Figure = {
  layers: [{
    solids: [egg(0, -0.06, 0.88, 0.78), bar(0, 0.6, 0.2, 0, 0.8, 0.14)],
    bumps: [-1.05, -0.63, -0.21, 0.21, 0.63, 1.05].map((a) => dent(bar(Math.sin(a) * 0.3, 0.6 - Math.cos(a) * 0.35, 0.04, Math.sin(a) * 1.0, -Math.cos(a) * 0.95 + 0.1, 0.09), 0.8)),
  }],
};
const FILLERS: readonly Figure[] = [fish, crescent, starfish, heart, bird, shell];

// ── Placing and sampling ────────────────────────────────────────────────────

interface Placed {
  figure: Figure;
  /** Picks its colours */
  dye: number;
  x: number;
  y: number;
  /** Pixels per figure unit */
  size: number;
  flip: number;
  cos: number;
  sin: number;
}

interface Hit {
  /** 0 is the open ground */
  layer: number;
  /** In figure units times the size */
  height: number;
  eye: number;
}

const MELT = 0.09;

/** What lies at a point in the figure's own plane, or false when the point is beside it. */
function sampleFigure({ layers, eyes }: Figure, x: number, y: number, hit: Hit): boolean {
  for (let l = layers.length - 1; l >= 0; l--) {
    const { solids, bumps } = layers[l];
    let height = -Infinity;
    for (const solid of solids) {
      const [dx, dy] = [x - solid.x, y - solid.y];
      if (dx * dx + dy * dy > solid.reach * solid.reach) continue;
      const own = solid.height(x, y);
      const near = MELT - Math.abs(own - height);
      height = Math.max(own, height) + (near > 0 ? (near * near) / (4 * MELT) : 0);
    }
    if (height <= 0) continue;
    if (bumps) {
      for (const [solid, by] of bumps) {
        const [dx, dy] = [x - solid.x, y - solid.y];
        if (dx * dx + dy * dy > solid.reach * solid.reach) continue;
        const own = solid.height(x, y);
        if (own <= 0) continue;
        const t = Math.min(1, own / solid.thick);
        height += by * solid.thick * t * t * (3 - 2 * t);
      }
    }
    hit.layer = l + 1;
    hit.height = height;
    hit.eye = 0;
    if (eyes) for (const [ex, ey, r] of eyes) hit.eye = Math.max(hit.eye, Math.min(1, (1.25 - Math.hypot(x - ex, y - ey) / r) * 4));
    return true;
  }
  return false;
}

/** Hands out the large figures so that neighbours differ: a place in the plane picks from a shuffled ring. */
function heroPicker(seed: number): (x: number, y: number) => Figure {
  const ring = [...HEROES];
  const random = createRandom(seed);
  for (let i = ring.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ring[i], ring[j]] = [ring[j], ring[i]];
  }
  return (x, y) => ring[mod(Math.round(x / 0.42) + 5 * Math.round(y / 0.42), ring.length)];
}

// scheme-mode: semantic — bg gaps, two or three foregrounds take turns on the stripes, a second order inside the figures
export const hiddenFigureStripes: PatternGenerator = {
  name: 'hidden-figure-stripes',
  displayName: 'Hidden Figure Stripes',
  description:
    'Parallel stripes swell, bend and slip, and an elephant, a whale, a hand, a face, an owl or a cat rises out of them without a single outline. Op art, optical illusion, 3D relief lines, hidden animals.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const relief = getParam(options, paramDefs, 'relief');
    const figures = getParam(options, paramDefs, 'figures');
    // The big figures stay at least 3.6 stripes in radius, or a small picture would lose them all.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), (Math.min(width, height) * 0.31) / (MIN_PERIOD * 3.6));
    const whole = forkRand(rand);
    const unit = Math.min(width, height) / granularity;
    const period = Math.max(MIN_PERIOD, unit * PERIOD * stripeWidth);

    // ── Colour orders: one for the ground, another one inside every figure
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const clear = fgColors.filter((color) => contrastRatio(color, bg) >= 1.7);
    const pool = clear.length > 0 ? clear : [...fgColors];
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const accents = withoutColor(pool, ink);
    const accent = (i: number) => accents[i % accents.length];
    const order = Math.floor(whole() * 3);
    const ground = [[ink], [ink, accent(0)], [accent(0)]][order].map((color) => hexToRgb(color));
    const figureOrder = (i: number) => [[accent(i)], [accent(i + 1), accent(i + 1), ink], [ink, ink, accent(i + 1)]][order].map((color) => hexToRgb(color));

    // ── Layout: heroes, a few smaller figures, and little things between them
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.006,
      tiers: [
        { radius: 0.31, jitter: 0.12 },
        { radius: 0.18, jitter: 0.12, fill: 0.25 + 0.75 * figures },
        { radius: 0.088, jitter: 0.15, fill: figures * 0.8 },
      ].filter((tier) => tier.radius * unit > period * 3),
    });
    const heroOf = heroPicker(Math.floor(whole() * 4294967296));
    const placed: Placed[] = items.map(({ x, y, r, tier, rand: random }) => {
      const [roll, dye] = [random(), Math.floor(random() * 5040)];
      const turn = (random() - 0.5) * (tier === 2 ? 1.1 : 0.22);
      const figure = tier === 2 ? FILLERS[Math.floor(roll * FILLERS.length)] : heroOf((x - width / 2) / unit, (y - height / 2) / unit);
      return { figure, dye, x, y, size: r * (tier === 2 ? 1 : 1.02), flip: random() < 0.5 ? -1 : 1, cos: Math.cos(turn), sin: Math.sin(turn) };
    });

    // ── Height, layer and eye for every pixel. The layer number also says which figure it is.
    const heights = new Float32Array(width * height);
    const owners = new Uint32Array(width * height);
    const eyes = new Float32Array(width * height);
    const hit: Hit = { layer: 0, height: 0, eye: 0 };
    const sampleAt = (index: number, px: number, py: number) => {
      const { figure, x, y, size, flip, cos, sin } = placed[index];
      const [dx, dy] = [(px - x) / size, (py - y) / size];
      if (dx * dx + dy * dy > 1.6 || !sampleFigure(figure, (dx * cos + dy * sin) * flip, dy * cos - dx * sin, hit)) return 0;
      return index * 8 + hit.layer;
    };
    for (const [index, { x, y, size }] of placed.entries()) {
      const reach = size * 1.26;
      const [left, right] = [Math.max(0, Math.floor(x - reach)), Math.min(width - 1, Math.ceil(x + reach))];
      const [top, bottom] = [Math.max(0, Math.floor(y - reach)), Math.min(height - 1, Math.ceil(y + reach))];
      for (let py = top; py <= bottom; py++) {
        for (let px = left; px <= right; px++) {
          const at = py * width + px;
          if (owners[at] > 0) continue;
          const owner = sampleAt(index, px + 0.5, py + 0.5);
          if (owner === 0) continue;
          owners[at] = owner;
          heights[at] = hit.height * size;
          eyes[at] = hit.eye;
        }
      }
    }

    // ── Stripes: height pushes them along their normal, light makes them thin or fat
    const slant = [0, 0, 0.32, -0.32, Math.PI / 2, -0.5][Math.floor(whole() * 6)];
    const [nx, ny] = [Math.sin(slant), Math.cos(slant)];
    const [sway, swayTurn] = [whole() * TAU, whole() * TAU];
    const push = 0.12 + 0.24 * relief;
    const palettes = placed.map(({ dye }) => figureOrder(dye));
    const fatness = placed.map(({ dye }) => (order === 0 && contrastRatio(accent(dye), bg) < 2.6 ? 0.62 : 0.55));
    const thin = new Set(pool).size > 1 ? 0.35 : 0.27;
    const background = hexToRgb(bg);
    const image = ctx.getImageData(0, 0, width, height);
    const { data } = image;
    const tone = [0, 0, 0];

    /** Adds the colour at a point, `weight` times. The slopes are heights per pixel. */
    const addColor = (px: number, py: number, owner: number, lift: number, eye: number, slopeX: number, slopeY: number, weight: number) => {
      const [x, y] = [px - width / 2, py - height / 2];
      const swell = Math.sin((x * ny - y * nx) / (unit * 0.21) + sway + Math.sin((y / unit) * 2.3 + swayTurn) * 1.4) * 0.011 * unit;
      const phase = (x * nx + y * ny + push * lift + swell) / period + (owner > 0 ? 0.5 * (owner & 7) : 0);
      const growth = Math.hypot(nx + push * slopeX, ny + push * slopeY) / period;
      const facing = Math.max(-1, Math.min(1, (slopeX * 0.5 + slopeY * 0.86) / 1.5));
      const lit = night ? facing : -facing;
      const fat = owner === 0 ? thin : Math.max(0.17, Math.min(0.88, fatness[owner >> 3] + lit * (0.2 + 0.2 * relief)));
      const share = eye > 0 ? fat + (1.05 - fat) * eye : fat;
      const line = Math.floor(phase);
      const cover = Math.max(0, Math.min(1, 0.5 + (share / 2 - Math.abs(phase - line - 0.5)) / Math.max(growth, 1e-6)));
      const colors = owner === 0 ? ground : palettes[owner >> 3];
      const color = colors[((line % colors.length) + colors.length) % colors.length];
      for (let c = 0; c < 3; c++) tone[c] += (background[c] + (color[c] - background[c]) * cover) * weight;
    };

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const at = py * width + px;
        const owner = owners[at];
        const left = px > 0 ? owners[at - 1] : owner;
        const right = px < width - 1 ? owners[at + 1] : owner;
        const up = py > 0 ? owners[at - width] : owner;
        const down = py < height - 1 ? owners[at + width] : owner;
        const lift = heights[at];
        let [slopeX, slopeY] = [0, 0];
        if (owner > 0) {
          const spanX = Number(right === owner && px < width - 1) + Number(left === owner && px > 0);
          const spanY = Number(down === owner && py < height - 1) + Number(up === owner && py > 0);
          if (spanX > 0) slopeX = ((right === owner && px < width - 1 ? heights[at + 1] : lift) - (left === owner && px > 0 ? heights[at - 1] : lift)) / spanX;
          if (spanY > 0) slopeY = ((down === owner && py < height - 1 ? heights[at + width] : lift) - (up === owner && py > 0 ? heights[at - width] : lift)) / spanY;
        }
        tone[0] = tone[1] = tone[2] = 0;
        if (left === owner && right === owner && up === owner && down === owner) {
          addColor(px + 0.5, py + 0.5, owner, lift, eyes[at], slopeX, slopeY, 1);
        } else {
          // A layer ends inside this pixel: look at nine points in it.
          const index = Math.max(owner, left, right, up, down) >> 3;
          for (let i = 0; i < 9; i++) {
            const [sx, sy] = [px + ((i % 3) + 0.5) / 3, py + (Math.floor(i / 3) + 0.5) / 3];
            const own = sampleAt(index, sx, sy);
            addColor(sx, sy, own, own > 0 ? hit.height * placed[index].size : 0, own > 0 ? hit.eye : 0, own > 0 ? slopeX : 0, own > 0 ? slopeY : 0, 1 / 9);
          }
        }
        data[at * 4] = tone[0];
        data[at * 4 + 1] = tone[1];
        data[at * 4 + 2] = tone[2];
      }
    }
    ctx.putImageData(image, 0, 0);
  },
};
