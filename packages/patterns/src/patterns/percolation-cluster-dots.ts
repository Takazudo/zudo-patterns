import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { colorOffsetParam, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const SIN60 = Math.sqrt(3) / 2;

/**
 * Percolation thresholds p_c — the occupancy at which a cluster first spans the
 * lattice. They are properties of the lattice geometry (exact for the
 * triangular-site and square-bond cases, numerical for the other two), not
 * anything the code can derive, and the pattern only exists in a narrow window
 * around them: below p_c the field is dust, above it a solid blanket, at it the
 * spanning cluster turns fractal. Indexed [lattice][mode].
 */
const PC: readonly (readonly number[])[] = [
  // square:     site 0.5927 (numerical),  bond 1/2 (exact)
  [0.5927, 0.5],
  // triangular: site 1/2 (exact),         bond 2*sin(pi/18) (exact)
  [0.5, 2 * Math.sin(Math.PI / 18)],
];

const LATTICE_TRIANGULAR = 1;
const MODE_BOND = 1;
const COLOR_RAMP = 1;

/** Site spacing in px at granularity 1 — about 100 sites across a 600px canvas. */
const BASE_PITCH = 6;
/** Below this the dots stop reading as dots. */
const MIN_PITCH_PX = 3.5;
/** Ceiling on lattice sites; the pitch widens rather than exceed it. */
const MAX_SITES = 48000;
/**
 * Forward bonds per site: right, plus the two below (the square lattice uses
 * only the first of those). Visiting right-and-below covers each lattice edge
 * exactly once.
 */
const FORWARD_SLOTS = 3;
/** Quantisation of the continuous size ramp, so dots still batch by tone. */
const RAMP_STEPS = 16;
/** Palette slots 0..5 rank the biggest clusters; slot 6 is the dust tone. */
const RANK_SLOTS = 6;
const DUST_SLOT = 6;

const paramDefs: ParamDef[] = [
  {
    // Occupancy relative to the lattice's own p_c (see PC). The window is
    // deliberately asymmetric: just above the threshold is where the spanning
    // cluster is both present and still tendrilled.
    key: 'thresholdOffset',
    label: 'Occupancy vs Threshold',
    type: 'slider',
    min: -0.03,
    max: 0.06,
    step: 0.005,
    defaultValue: 0,
  },
  {
    key: 'lattice',
    label: 'Lattice',
    type: 'select',
    options: [
      { value: 0, label: 'Square (4-neighbour)' },
      { value: LATTICE_TRIANGULAR, label: 'Triangular (6-neighbour)' },
    ],
    defaultValue: 0,
  },
  {
    key: 'percolationMode',
    label: 'Percolation Mode',
    type: 'select',
    options: [
      { value: 0, label: 'Site' },
      { value: MODE_BOND, label: 'Bond' },
    ],
    defaultValue: 0,
  },
  {
    key: 'colorMode',
    label: 'Color Rule',
    type: 'select',
    options: [
      { value: 0, label: 'Cluster Rank' },
      { value: COLOR_RAMP, label: 'Cluster Size Ramp' },
    ],
    defaultValue: 0,
  },
  {
    key: 'dotRadius',
    label: 'Dot Radius',
    type: 'slider',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    key: 'bondWidth',
    label: 'Bond Width',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    key: 'spanningBoost',
    label: 'Spanning Cluster Weight',
    type: 'slider',
    min: 1,
    max: 2.2,
    step: 0.05,
    defaultValue: 1.45,
  },
  {
    key: 'dustCutoff',
    label: 'Dust Cutoff',
    type: 'slider',
    min: 1,
    max: 20,
    step: 1,
    defaultValue: 4,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Percolation Cluster Dots — a dot lattice occupied at random near the
 * percolation threshold, coloured by CONNECTIVITY rather than by position.
 *
 * Connected components are labelled with union-find and ranked by size, so the
 * one giant tendrilled cluster that snakes across the canvas takes the accent
 * colour while a dust of small isolated clusters fills the gaps. Bonds are
 * stroked under the dots because they are what makes membership visible —
 * without them the eye reads confetti; with them the giant reads as one
 * continuous organism.
 *
 * The composition is emergent, not placed: no per-dot rule can produce the
 * spanning cluster, because its shape is a fact about the whole graph.
 */
// scheme-mode: indexed — one fg slot per cluster rank, last slot for dust
export const percolationClusterDots: PatternGenerator = {
  name: 'percolation-cluster-dots',
  displayName: 'Percolation Cluster Dots',
  description:
    'A random dot lattice at the percolation threshold, coloured by connected component so one giant tendrilled cluster spans the canvas among isolated dust',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const thresholdOffset = getParam(options, paramDefs, 'thresholdOffset');
    const latticeKind = Math.round(getParam(options, paramDefs, 'lattice'));
    const percolationMode = Math.round(getParam(options, paramDefs, 'percolationMode'));
    const colorMode = Math.round(getParam(options, paramDefs, 'colorMode'));
    const dotRadiusRatio = getParam(options, paramDefs, 'dotRadius');
    const bondWidthRatio = getParam(options, paramDefs, 'bondWidth');
    const spanningBoost = getParam(options, paramDefs, 'spanningBoost');
    const dustCutoff = Math.round(getParam(options, paramDefs, 'dustCutoff'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const tri = latticeKind === LATTICE_TRIANGULAR;
    const bondMode = percolationMode === MODE_BOND;
    const p = PC[tri ? 1 : 0][bondMode ? 1 : 0] + thresholdOffset;

    // Granularity is the lattice pitch: it scales the site spacing, so a coarse
    // setting gives fewer, larger dots over the same canvas.
    const pitch = Math.max(
      BASE_PITCH * granularity,
      MIN_PITCH_PX,
      Math.sqrt((width * height) / MAX_SITES),
    );
    // Triangular rows nest at sin(60) of the pitch; square rows are square.
    const rowH = tri ? pitch * SIN60 : pitch;
    const cols = Math.ceil(width / pitch) + 2;
    const rows = Math.ceil(height / rowH) + 2;
    const n = cols * rows;
    const ox = (width - (cols - 1) * pitch) / 2;
    const oy = (height - (rows - 1) * rowH) / 2;

    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let r = 0; r < rows; r++) {
      // Odd triangular rows sit half a pitch to the right; that stagger is what
      // gives each site six neighbours instead of four.
      const shift = tri && (r & 1) === 1 ? 0.5 : 0;
      for (let q = 0; q < cols; q++) {
        const i = r * cols + q;
        xs[i] = ox + (q + shift) * pitch;
        ys[i] = oy + r * rowH;
      }
    }

    // Both fields are drawn every run, in fixed index order, so switching
    // percolation mode re-reads the same PRNG stream instead of shifting it.
    const siteOpen = new Uint8Array(n);
    for (let i = 0; i < n; i++) siteOpen[i] = rand() < p ? 1 : 0;
    const bondOpen = new Uint8Array(n * FORWARD_SLOTS);
    for (let k = 0; k < bondOpen.length; k++) bondOpen[k] = rand() < p ? 1 : 0;

    // Site percolation randomises the SITES — a bond exists where both ends are
    // occupied. Bond percolation keeps every site and randomises the BONDS,
    // leaving unjoined sites behind as singletons for a lacier net.
    const live = new Uint8Array(n);
    if (bondMode) live.fill(1);
    else live.set(siteOpen);

    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (start: number): number => {
      let root = start;
      while (parent[root] !== root) {
        parent[root] = parent[parent[root]];
        root = parent[root];
      }
      return root;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra === rb) return;
      // Union toward the LOWER index, so a cluster's root is always its lowest
      // site — which is exactly the tie-break the size ranking needs, for free.
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    };

    const bondA: number[] = [];
    const bondB: number[] = [];
    for (let r = 0; r < rows; r++) {
      // The two neighbours in the row below sit at q+s and q+s+1, with s
      // flipping on row parity to follow the half-pitch stagger.
      const s = tri && (r & 1) === 0 ? -1 : 0;
      for (let q = 0; q < cols; q++) {
        const i = r * cols + q;
        for (let slot = 0; slot < FORWARD_SLOTS; slot++) {
          let jq: number;
          let jr: number;
          if (slot === 0) {
            jq = q + 1;
            jr = r;
          } else if (tri) {
            jq = q + s + (slot - 1);
            jr = r + 1;
          } else if (slot === 1) {
            jq = q;
            jr = r + 1;
          } else {
            continue;
          }
          if (jq < 0 || jq >= cols || jr >= rows) continue;
          const j = jr * cols + jq;
          const open = bondMode
            ? bondOpen[i * FORWARD_SLOTS + slot] === 1
            : live[i] === 1 && live[j] === 1;
          if (!open) continue;
          bondA.push(i);
          bondB.push(j);
          union(i, j);
        }
      }
    }

    const size = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (live[i] === 1) size[find(i)]++;
    }
    const roots: number[] = [];
    for (let i = 0; i < n; i++) {
      if (size[i] > 0) roots.push(i);
    }
    if (roots.length === 0) return;
    roots.sort((a, b) => size[b] - size[a] || a - b);

    // Colour is carried by cluster rank/size, so the tones must stay mutually
    // distinguishable even when the palette is thin. The two-colour render sweep
    // leaves ONE fg colour, which would erase the giant-vs-dust distinction that
    // is this pattern's whole point — and even a 2-6 colour palette is too short
    // for the rank slots. When there aren't enough hues, fade by VALUE toward the
    // background instead so the giant reads at full strength and the dust recedes.
    const RANK_TONES = RANK_SLOTS + 1; // ranks 0..5 plus the dust slot at 6
    const tones: string[] = [];
    if (colorMode === COLOR_RAMP) {
      if (fgColors.length >= 2) {
        for (let k = 0; k < RAMP_STEPS; k++) {
          const pos = (k / (RAMP_STEPS - 1)) * (fgColors.length - 1);
          const lo = Math.floor(pos);
          const hi = Math.min(lo + 1, fgColors.length - 1);
          tones.push(
            lerpColor(
              fgColors[(colorOffset + lo) % fgColors.length],
              fgColors[(colorOffset + hi) % fgColors.length],
              pos - lo,
            ),
          );
        }
      } else {
        // Single hue: ramp by value from a background-muted low end to full strength.
        const base = fgColors[colorOffset % fgColors.length];
        const lo = lerpColor(base, bg, 0.72);
        for (let k = 0; k < RAMP_STEPS; k++) {
          tones.push(lerpColor(lo, base, k / (RAMP_STEPS - 1)));
        }
      }
    } else if (fgColors.length >= RANK_TONES) {
      for (let k = 0; k < RANK_TONES; k++) {
        tones.push(fgColors[(colorOffset + k) % fgColors.length]);
      }
    } else {
      // Too few hues for one-per-rank: rank 0 (the giant) keeps full strength as
      // the accent; successive ranks fade toward bg and the dust fades most, so
      // the emergent giant-vs-dust reading survives on a one-colour palette.
      const base = fgColors[colorOffset % fgColors.length];
      for (let k = 0; k < RANK_SLOTS; k++) {
        tones.push(lerpColor(base, bg, (k / RANK_SLOTS) * 0.5));
      }
      tones.push(lerpColor(base, bg, 0.62));
    }

    const giantRoot = roots[0];
    const logMax = Math.log(size[giantRoot] + 1);
    const clusterTone = new Int32Array(n).fill(-1);
    for (let rank = 0; rank < roots.length; rank++) {
      const root = roots[rank];
      if (colorMode === COLOR_RAMP) {
        // Log ramp: cluster sizes at p_c span orders of magnitude, so a linear
        // one would drop everything but the giant into the bottom bucket.
        const t = Math.log(size[root] + 1) / logMax;
        clusterTone[root] = Math.min(RAMP_STEPS - 1, Math.round(t * (RAMP_STEPS - 1)));
      } else {
        // The largest cluster takes the accent slot and the next few take
        // successive slots; everything under the size cutoff (or past the
        // palette) collapses into one muted dust tone, so the giant reads as
        // the only structure.
        clusterTone[root] = size[root] >= dustCutoff && rank < RANK_SLOTS ? rank : DUST_SLOT;
      }
    }

    const siteTone = new Int32Array(n).fill(-1);
    const siteGiant = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (live[i] !== 1) continue;
      const root = find(i);
      siteTone[i] = clusterTone[root];
      siteGiant[i] = root === giantRoot ? 1 : 0;
    }

    const dotR = dotRadiusRatio * pitch;
    const bondW = Math.max(0.4, bondWidthRatio * pitch);
    ctx.lineCap = 'round';

    const strokeBonds = (giant: boolean): void => {
      ctx.lineWidth = giant ? bondW * spanningBoost : bondW;
      for (let t = 0; t < tones.length; t++) {
        let started = false;
        for (let b = 0; b < bondA.length; b++) {
          const i = bondA[b];
          if (siteTone[i] !== t || (siteGiant[i] === 1) !== giant) continue;
          if (!started) {
            ctx.beginPath();
            started = true;
          }
          const j = bondB[b];
          ctx.moveTo(xs[i], ys[i]);
          ctx.lineTo(xs[j], ys[j]);
        }
        if (started) {
          ctx.strokeStyle = tones[t];
          ctx.stroke();
        }
      }
    };

    const fillDots = (giant: boolean): void => {
      const r = giant ? dotR * spanningBoost : dotR;
      for (let t = 0; t < tones.length; t++) {
        let started = false;
        for (let i = 0; i < n; i++) {
          if (siteTone[i] !== t || (siteGiant[i] === 1) !== giant) continue;
          if (!started) {
            ctx.beginPath();
            started = true;
          }
          ctx.moveTo(xs[i] + r, ys[i]);
          ctx.arc(xs[i], ys[i], r, 0, TAU);
        }
        if (started) {
          ctx.fillStyle = tones[t];
          ctx.fill();
        }
      }
    };

    // Bonds under dots, and the spanning cluster over everything else so its
    // boosted weight lets it dominate the field it threads through.
    strokeBonds(false);
    fillDots(false);
    strokeBonds(true);
    fillDots(true);
  },
};
