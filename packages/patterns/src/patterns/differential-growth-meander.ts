import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { colorOffsetParam, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

/**
 * Mandatory workload caps (pgen#4172). Growth is open-ended — the cord keeps gaining
 * nodes for as long as it is relaxed — so both are hard ceilings rather than
 * tuning. MAX_ITERATIONS is the invariant the Growth Steps slider's range must
 * respect; it currently tops out well below it.
 */
const MAX_NODES = 4000;
const MAX_ITERATIONS = 2000;
/**
 * Floor that keeps every cord a closed polygon, including at thumbnail sizes
 * where the seed circle can start out shorter than a single edge.
 */
const MIN_RING_NODES = 8;

/**
 * Cord self-spacing and split threshold in px at granularity 1. The repulsion
 * radius deliberately runs several edges long: a cord where each node pushes on
 * a whole span of its own neighbours is what buckles, and the radius is what
 * sets the ruffle's fold spacing.
 */
const BASE_REPEL_RADIUS = 18;
// Tuned against the node cap: at granularity 1 these make the cord's reachable
// radius land exactly on the containment disk, saturating it with ~4000 nodes
// and ~15 folds from centre to rim. Raising the edge buys folds but costs reach;
// the pair is solved together, so change them together.
const BASE_MAX_EDGE = 3.8;
/**
 * Split threshold as a fraction of the repulsion radius. This RATIO is the
 * load-bearing half of the pair above and is preserved whatever clamps the
 * radius: repulsion only buckles a cord when its radius spans several edges, so
 * scaling one without the other silently kills the growth.
 */
const EDGE_TO_REPEL = BASE_MAX_EDGE / BASE_REPEL_RADIUS;
/**
 * Fewest folds from centre to rim that still read as a ruffle. At the coarsest
 * granularities the cord would have room for only two or three switchbacks and
 * would read as a wobbly loop rather than as differential growth, so the
 * self-spacing is clamped to keep at least this many. The cost is that the top
 * of the granularity range flattens out; a bare loop that misses the concept
 * entirely is the worse trade.
 */
const MIN_FOLDS_IN_RADIUS = 4;
/** Edges below this fraction of maxEdge have collapsed; their node is dropped. */
const MIN_EDGE_RATIO = 0.4;
/**
 * Cord edges spring toward this multiple of the split threshold, and the
 * overshoot is what makes the cord GROW.
 *
 * Splitting an edge cannot lengthen a cord on its own — a midpoint adds no
 * length — and repulsion cannot either: along a smooth cord the push from the
 * neighbours on each side very nearly cancels, leaving a net outward drift of
 * ~0.1px/step that would need thousands of iterations to fill the disk. So
 * elongation is an INPUT here: every edge relaxes past maxEdge, splits, and both
 * halves spring back out, which turns each new node into new cord.
 */
const GROWTH_OVERSHOOT = 1.35;
/** Edge-spring stiffness — sets how fast the cord elongates. */
const CORD_TENSION = 0.12;
/**
 * Fraction of the repulsion radius the folds actually settle at. Repulsion sets
 * the spacing but the smoothing term pulls against it, so a relaxed cord packs a
 * little tighter than the radius alone predicts. Measured off renders at ~0.7.
 */
const FOLD_SPACING_RATIO = 0.7;
/** Containment push-back — soft, so the cord folds rather than flattening onto the rim. */
const CONTAIN_STRENGTH = 0.5;
/**
 * Hash cells run slightly wider than the repulsion radius, leaving slack for
 * movement within a step so a 3x3 block query still sees every neighbour.
 */
const HASH_CELL_SLACK = 1.25;
/**
 * Ceiling on the hash grid dimension, so a very fine granularity cannot blow the
 * grid up. A coarser cell only widens the query; it never breaks it.
 */
const HASH_DIM_CAP = 192;
/**
 * Canvas size the px constants above are tuned against. The cord's geometry
 * scales with the canvas so the ruffle fills any size — the node cap bounds the
 * work regardless of resolution, so unlike a lattice sim there is nothing to be
 * gained by pinning the cord to absolute pixels.
 */
const REFERENCE_DIM = 600;
/** Floor on that scaling, so a thumbnail does not drive the cord sub-pixel. */
const MIN_SIZE_SCALE = 0.5;
/** Seed cord: a small circle of nodes. The first resample adapts the count. */
const SEED_NODES = 24;
const SEED_RADIUS_RATIO = 0.12;

const paramDefs: ParamDef[] = [
  {
    key: 'relaxSteps',
    label: 'Growth Steps',
    type: 'slider',
    // The floor matters: the cord needs enough steps to saturate its disk AND
    // then relax, or it is caught mid-growth as a bare loop.
    min: 150,
    max: 500,
    step: 10,
    defaultValue: 300,
  },
  {
    key: 'ringCount',
    label: 'Cord Count',
    type: 'slider',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    key: 'repulsion',
    label: 'Repulsion',
    type: 'slider',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    key: 'attraction',
    label: 'Attraction',
    type: 'slider',
    min: 0.04,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.14,
  },
  {
    key: 'jitter',
    label: 'Growth Jitter',
    type: 'slider',
    min: 0,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    key: 'spread',
    label: 'Containment Spread',
    type: 'slider',
    // Floored high enough that the ruffle always reads as the subject of the
    // canvas rather than a medallion adrift in it.
    min: 0.36,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.45,
  },
  {
    // Stroke as a fraction of the fold spacing rather than absolute pixels, so
    // the cord keeps its proportion to the ruffle at every granularity: near
    // 0.45 the folds almost kiss, near 0.1 they read as fine line work.
    key: 'cordWidth',
    label: 'Cord Weight',
    type: 'slider',
    min: 0.08,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Differential Growth Meander — a single closed cord that has outgrown its own
 * space, folding into a dense labyrinthine ruffle.
 *
 * Each node is pulled toward the midpoint of its two cord neighbours (which
 * keeps the line smooth) and pushed off every node within the repulsion radius
 * (which forbids self-contact). Stretched edges gain a midpoint, so the cord
 * grows longer while the containment disk does not grow at all — and the only
 * way to fit is to crinkle. That is the brain-coral / kale-frill look.
 *
 * Unlike a carved maze there are no walls, junctions or dead ends: one unbroken
 * path meanders and nests without ever touching itself.
 */
// scheme-mode: minimal-2 — bg plus one fg slot per cord
export const differentialGrowthMeander: PatternGenerator = {
  name: 'differential-growth-meander',
  displayName: 'Differential Growth Meander',
  description:
    'One closed cord grown past the room it has, folding into a nested labyrinthine ruffle with no junctions, dead ends or self-crossings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { fgColors } = setupPatternRender(ctx, options);

    const relaxSteps = Math.round(getParam(options, paramDefs, 'relaxSteps'));
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const repulsion = getParam(options, paramDefs, 'repulsion');
    const attraction = getParam(options, paramDefs, 'attraction');
    const jitterAmp = getParam(options, paramDefs, 'jitter');
    const spread = getParam(options, paramDefs, 'spread');
    const cordWidth = getParam(options, paramDefs, 'cordWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;

    // Granularity scales the cord's whole geometry — self-spacing, edge length
    // and stroke — so a coarse setting gives a chunkier ruffle over the same disk.
    const sizeScale = Math.max(MIN_SIZE_SCALE, minDim / REFERENCE_DIM);
    const containR = minDim * spread;
    // Clamped so the coarsest granularities still ruffle rather than degenerating
    // into a bare loop; the edge follows the radius to keep the ratio the growth
    // depends on.
    const repelR = Math.min(
      BASE_REPEL_RADIUS * granularity * sizeScale,
      containR / MIN_FOLDS_IN_RADIUS,
    );
    const repelR2 = repelR * repelR;
    const maxEdge = repelR * EDGE_TO_REPEL;
    const minEdge = maxEdge * MIN_EDGE_RATIO;
    const restEdge = maxEdge * GROWTH_OVERSHOOT;
    const steps = Math.min(relaxSteps, MAX_ITERATIONS);
    const rings = Math.max(1, Math.min(3, ringCount));

    // A folded cord covers area at a rate set by its fold spacing, so the node
    // cap fixes the largest disk the cord could ever saturate. Shrink the
    // containment to that, and a fine granularity yields a small dense ruffle
    // rather than a sparse one adrift in the canvas.
    //
    // restEdge — not maxEdge — converts nodes to cord length: the moment growth
    // stops, nothing cuts the edges any more and the springs relax them out to
    // their rest length, stretching the finished cord by a third.
    const foldSpacing = repelR * FOLD_SPACING_RATIO;
    const reachableR = Math.sqrt((MAX_NODES * restEdge * foldSpacing) / Math.PI);
    const maxR = Math.min(containR, reachableR);

    // Growth stops when the disk is FULL, not when the buffer is. The elongation
    // spring overpowers repulsion, so left to run against the raw node cap it
    // crams many times more cord into the disk than fits at the fold spacing and
    // the folds merge into a solid blob. This is the exact inverse of reachableR
    // above, so it never exceeds MAX_NODES.
    const capacityNodes = Math.floor((Math.PI * maxR * maxR) / (foldSpacing * restEdge));
    // Hard buffer bound per cord — the mandatory node cap, shared out evenly so
    // one cord cannot starve the others.
    const ringBufferCap = Math.floor(MAX_NODES / rings);
    const ringGrowCap = Math.max(
      MIN_RING_NODES,
      Math.min(Math.floor(capacityNodes / rings), ringBufferCap),
    );

    // Cords live back-to-back in one flat buffer so the spatial hash covers every
    // node — that is what makes separate cords repel each other, not just
    // themselves. `starts` has rings + 1 entries; cord i is [starts[i], starts[i+1]).
    let xs = new Float64Array(MAX_NODES);
    let ys = new Float64Array(MAX_NODES);
    let sx = new Float64Array(MAX_NODES);
    let sy = new Float64Array(MAX_NODES);
    let starts: number[] = [];
    let total = 0;

    const seedR = Math.max(2, minDim * SEED_RADIUS_RATIO * (rings > 1 ? 0.7 : 1));
    const ringOffset = rings > 1 ? maxR * 0.42 : 0;
    for (let ring = 0; ring < rings; ring++) {
      starts.push(total);
      const a0 = (ring / rings) * TAU;
      const ox = cx + Math.cos(a0) * ringOffset;
      const oy = cy + Math.sin(a0) * ringOffset;
      for (let k = 0; k < SEED_NODES; k++) {
        const a = (k / SEED_NODES) * TAU;
        // Jitter the seed circle: a perfectly symmetric cord would inflate into
        // a bigger circle instead of buckling.
        xs[total] = ox + Math.cos(a) * seedR + (rand() - 0.5) * seedR * 0.2;
        ys[total] = oy + Math.sin(a) * seedR + (rand() - 0.5) * seedR * 0.2;
        total++;
      }
    }
    starts.push(total);

    // Uniform spatial hash over the containment disk. One cell per repulsion
    // radius means a 3x3 block holds every node that can push on the centre one,
    // and repulsion itself keeps the nodes per cell bounded — so the query stays
    // O(1) per node however long the cord grows.
    const hashHalf = maxR * 1.4 + repelR;
    const span = hashHalf * 2;
    const hashCell = Math.max(repelR * HASH_CELL_SLACK, span / HASH_DIM_CAP);
    const hgw = Math.max(1, Math.ceil(span / hashCell));
    const hCells = hgw * hgw;
    const hashOx = cx - hashHalf;
    const hashOy = cy - hashHalf;
    const cellCursor = new Int32Array(hCells);
    const cellStart = new Int32Array(hCells + 1);
    const cellItems = new Int32Array(MAX_NODES);
    const nodeCell = new Int32Array(MAX_NODES);

    for (let step = 0; step < steps; step++) {
      // Rebuild the hash by counting sort — no allocation per step.
      cellCursor.fill(0);
      for (let i = 0; i < total; i++) {
        let gx = Math.floor((xs[i] - hashOx) / hashCell);
        let gy = Math.floor((ys[i] - hashOy) / hashCell);
        if (gx < 0) gx = 0;
        else if (gx >= hgw) gx = hgw - 1;
        if (gy < 0) gy = 0;
        else if (gy >= hgw) gy = hgw - 1;
        const c = gy * hgw + gx;
        nodeCell[i] = c;
        cellCursor[c]++;
      }
      cellStart[0] = 0;
      for (let c = 0; c < hCells; c++) cellStart[c + 1] = cellStart[c] + cellCursor[c];
      for (let c = 0; c < hCells; c++) cellCursor[c] = cellStart[c];
      for (let i = 0; i < total; i++) cellItems[cellCursor[nodeCell[i]]++] = i;

      for (let ring = 0; ring < rings; ring++) {
        const s = starts[ring];
        const n = starts[ring + 1] - s;
        if (n < 3) continue;
        for (let k = 0; k < n; k++) {
          const i = s + k;
          const prev = s + (k === 0 ? n - 1 : k - 1);
          const next = s + (k === n - 1 ? 0 : k + 1);
          let px = xs[i];
          let py = ys[i];

          // SMOOTH toward the midpoint of the two cord neighbours — this is what
          // keeps the line clean rather than kinked.
          px += ((xs[prev] + xs[next]) * 0.5 - px) * attraction;
          py += ((ys[prev] + ys[next]) * 0.5 - py) * attraction;

          // GROW: spring both cord edges toward restEdge. Because restEdge
          // overshoots the split threshold, edges keep stretching past it and
          // splitting, so the cord gains length while its disk does not.
          for (let e = 0; e < 2; e++) {
            const nb = e === 0 ? prev : next;
            const ex = px - xs[nb];
            const ey = py - ys[nb];
            const ed = Math.sqrt(ex * ex + ey * ey);
            if (ed === 0) continue;
            // Positive past restEdge (pull together), negative under it (push apart).
            const t = ((ed - restEdge) / ed) * CORD_TENSION;
            px -= ex * t;
            py -= ey * t;
          }

          // REPEL from every node inside the radius, its own cord or another.
          // This is the term that forbids self-contact and forces an over-long
          // cord to buckle instead of crossing.
          let fx = 0;
          let fy = 0;
          const gx = Math.min(hgw - 1, Math.max(0, Math.floor((px - hashOx) / hashCell)));
          const gy = Math.min(hgw - 1, Math.max(0, Math.floor((py - hashOy) / hashCell)));
          const y0 = Math.max(0, gy - 1);
          const y1 = Math.min(hgw - 1, gy + 1);
          const x0 = Math.max(0, gx - 1);
          const x1 = Math.min(hgw - 1, gx + 1);
          for (let ny = y0; ny <= y1; ny++) {
            for (let nx = x0; nx <= x1; nx++) {
              const c = ny * hgw + nx;
              for (let t = cellStart[c]; t < cellStart[c + 1]; t++) {
                const j = cellItems[t];
                if (j === i) continue;
                const dx = px - xs[j];
                const dy = py - ys[j];
                const d2 = dx * dx + dy * dy;
                if (d2 >= repelR2 || d2 === 0) continue;
                const d = Math.sqrt(d2);
                // Unit vector away from j, faded to nothing at the radius.
                const f = (1 - d / repelR) / d;
                fx += dx * f;
                fy += dy * f;
              }
            }
          }
          px += fx * repulsion;
          py += fy * repulsion;

          // Growth jitter — the symmetry breaker, drawn per node in fixed order
          // every step.
          px += (rand() - 0.5) * jitterAmp;
          py += (rand() - 0.5) * jitterAmp;

          // Soft containment: past the disk the node is eased back, so the cord
          // runs out of room and has to fold.
          const ox = px - cx;
          const oy = py - cy;
          const dist = Math.sqrt(ox * ox + oy * oy);
          if (dist > maxR) {
            const pull = ((dist - maxR) / dist) * CONTAIN_STRENGTH;
            px -= ox * pull;
            py -= oy * pull;
          }

          xs[i] = px;
          ys[i] = py;
        }
      }

      // Resample: stretched edges gain a midpoint, collapsed ones lose a node.
      // This is the growth — the cord gains length while its disk does not.
      let write = 0;
      const nextStarts: number[] = [];
      for (let ring = 0; ring < rings; ring++) {
        const s = starts[ring];
        const n = starts[ring + 1] - s;
        nextStarts.push(write);
        // Per-cord share of the buffer, so one cord cannot starve the others.
        const ringEnd = Math.min(MAX_NODES, write + ringBufferCap);
        // Decided ONCE for the whole cord, not per node. Deciding per node would
        // let the low-index end take every split as the budget filled up, so one
        // side of the cord would ruffle and the far side stay a smooth arc.
        const mayGrow = n < ringGrowCap;
        let dropped = 0;
        for (let k = 0; k < n; k++) {
          if (write >= ringEnd) break;
          const i = s + k;
          const j = s + (k === n - 1 ? 0 : k + 1);
          const dx = xs[j] - xs[i];
          const dy = ys[j] - ys[i];
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < minEdge && n - dropped - 1 >= MIN_RING_NODES) {
            dropped++;
            continue;
          }
          sx[write] = xs[i];
          sy[write] = ys[i];
          write++;
          if (mayGrow && d > maxEdge && write < ringEnd) {
            sx[write] = xs[i] + dx * 0.5;
            sy[write] = ys[i] + dy * 0.5;
            write++;
          }
        }
      }
      nextStarts.push(write);
      starts = nextStarts;
      total = write;
      const swapX = xs;
      xs = sx;
      sx = swapX;
      const swapY = ys;
      ys = sy;
      sy = swapY;
    }

    // Only the final curve is drawn. At this node density the polyline reads as
    // a perfectly smooth cord.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.5, cordWidth * repelR);
    // One fg slot per cord when the palette can supply distinct hues; otherwise
    // (the two-colour render sweep, where every cord would share one colour)
    // separate them by lightness so overlapping ruffles stay legible.
    const cordBase = fgColors[colorOffset % fgColors.length];
    const cordColor = (ring: number): string => {
      if (fgColors.length >= rings) return fgColors[(colorOffset + ring) % fgColors.length];
      const t = rings === 1 ? 0 : ring / (rings - 1);
      return lerpColor(darken(cordBase, 0.55), lighten(cordBase, 0.4), t);
    };
    for (let ring = 0; ring < rings; ring++) {
      const s = starts[ring];
      const n = starts[ring + 1] - s;
      if (n < 3) continue;
      ctx.strokeStyle = cordColor(ring);
      ctx.beginPath();
      ctx.moveTo(xs[s], ys[s]);
      for (let k = 1; k < n; k++) ctx.lineTo(xs[s + k], ys[s + k]);
      ctx.closePath();
      ctx.stroke();
    }
  },
};
