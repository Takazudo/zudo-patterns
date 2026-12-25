import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const MAX_GRAINS = 2_400;
const MAX_RELAXATION_PASSES = 42;
const GRAIN_RADIUS_FROM_UNIT = 0.515;

const paramDefs: ParamDef[] = [
  {
    key: 'grainCount',
    label: 'Grain Count',
    type: 'slider',
    min: 48,
    max: 260,
    step: 1,
    defaultValue: 150,
  },
  {
    key: 'sizeSpread',
    label: 'Size Spread',
    type: 'slider',
    min: 0.05,
    max: 0.52,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    key: 'compressionAngle',
    label: 'Compression Angle',
    type: 'slider',
    min: 0,
    max: 180,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'chainThreshold',
    label: 'Chain Threshold',
    type: 'slider',
    min: 0.5,
    max: 0.78,
    step: 0.01,
    defaultValue: 0.64,
  },
  {
    key: 'relaxationPasses',
    label: 'Relaxation Passes',
    type: 'slider',
    min: 8,
    max: MAX_RELAXATION_PASSES,
    step: 1,
    defaultValue: 26,
  },
  granularityParam({ label: 'Packing Density' }),
];

export interface JammingGrain {
  x: number;
  y: number;
  r: number;
  colorIndex: number;
}

export interface JammingContact {
  a: number;
  b: number;
  score: number;
}

export interface JammingLayoutMetrics {
  effectiveCount: number;
  cols: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  unitSize: number;
  grainDensity: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Area-derived packing metrics for direct/translated render parity. Under MUL
 * compensation a 3x canvas receives granularity 3, so count and area both grow
 * ninefold while the representative grain size remains constant in pixels.
 */
export function getJammingLayoutMetrics(
  width: number,
  height: number,
  requestedGrainCount: number,
  granularity: number,
): JammingLayoutMetrics {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const safeGranularity = Math.max(0.2, granularity);
  const baseCount = clamp(Math.round(requestedGrainCount), 24, MAX_GRAINS);
  const effectiveCount = clamp(
    Math.round(baseCount * safeGranularity * safeGranularity),
    24,
    MAX_GRAINS,
  );
  const area = safeWidth * safeHeight;
  const aspect = safeWidth / safeHeight;
  const baseCols = Math.max(1, Math.ceil(Math.sqrt(baseCount * aspect)));
  const baseRows = Math.max(1, Math.ceil(baseCount / baseCols));
  // Scaling the identity grid axes by sqrt(count ratio) preserves the former
  // g=1 cell geometry exactly and makes g=3 on a 3x viewport congruent. When
  // the hard count cap activates, the grid follows the capped population
  // rather than accumulating thousands of empty slots.
  const gridScale = Math.sqrt(effectiveCount / baseCount);
  const cols = Math.max(
    1,
    Math.min(effectiveCount, Math.round(baseCols * gridScale)),
  );
  const rows = Math.max(
    1,
    Math.ceil(effectiveCount / cols),
    Math.round(baseRows * gridScale),
  );
  const cellWidth = safeWidth / cols;
  const cellHeight = safeHeight / rows;
  return {
    effectiveCount,
    cols,
    rows,
    cellWidth,
    cellHeight,
    unitSize: Math.min(cellWidth, cellHeight),
    grainDensity: effectiveCount / area,
  };
}

export const __jammingForceChainPackTestHooks = {
  limits: { maxGrains: MAX_GRAINS },
  getLayoutMetrics: getJammingLayoutMetrics,
};

function confineGrain(grain: JammingGrain, width: number, height: number): void {
  const minX = grain.r;
  const maxX = width - grain.r;
  const minY = grain.r;
  const maxY = height - grain.r;
  grain.x = minX <= maxX ? clamp(grain.x, minX, maxX) : width / 2;
  grain.y = minY <= maxY ? clamp(grain.y, minY, maxY) : height / 2;
}

interface SpatialBuckets {
  buckets: Map<string, number[]>;
  cellSize: number;
}

function bucketKey(col: number, row: number): string {
  return `${col},${row}`;
}

function buildBuckets(
  grains: readonly JammingGrain[],
  reachScale: number,
): SpatialBuckets {
  let maxRadius = 0.5;
  for (const grain of grains) maxRadius = Math.max(maxRadius, grain.r);
  const cellSize = Math.max(1, maxRadius * 2 * reachScale);
  const buckets = new Map<string, number[]>();

  for (let i = 0; i < grains.length; i++) {
    const grain = grains[i];
    const col = Math.floor(grain.x / cellSize);
    const row = Math.floor(grain.y / cellSize);
    const key = bucketKey(col, row);
    const bucket = buckets.get(key) ?? [];
    bucket.push(i);
    buckets.set(key, bucket);
  }
  return { buckets, cellSize };
}

/**
 * Fixed-pass, spatially bounded overlap relaxation. Exported so the smoke test
 * can directly verify the finite/in-bounds invariant without relying on pixels.
 */
export function relaxJammingGrains(
  grains: JammingGrain[],
  width: number,
  height: number,
  requestedPasses: number,
  axisX = 1,
  axisY = 0,
): void {
  const passes = clamp(Math.floor(requestedPasses), 0, MAX_RELAXATION_PASSES);
  const centerX = width / 2;
  const centerY = height / 2;

  for (let pass = 0; pass < passes; pass++) {
    for (const grain of grains) confineGrain(grain, width, height);
    const grid = buildBuckets(grains, 1);

    for (let i = 0; i < grains.length; i++) {
      const a = grains[i];
      const col = Math.floor(a.x / grid.cellSize);
      const row = Math.floor(a.y / grid.cellSize);

      for (let nr = row - 1; nr <= row + 1; nr++) {
        for (let nc = col - 1; nc <= col + 1; nc++) {
          const bucket = grid.buckets.get(bucketKey(nc, nr)) ?? [];
          for (const j of bucket) {
            if (j <= i) continue;
            const b = grains[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let distance = Math.hypot(dx, dy);
            const overlap = a.r + b.r - distance;
            if (!(overlap > 0)) continue;

            if (distance < 1e-7) {
              const fallbackAngle = ((i * 0.754877666 + j * 0.569840291) % 1) * TAU;
              dx = Math.cos(fallbackAngle);
              dy = Math.sin(fallbackAngle);
              distance = 1;
            }
            const push = overlap * 0.34;
            const ux = dx / distance;
            const uy = dy / distance;
            a.x -= ux * push;
            a.y -= uy * push;
            b.x += ux * push;
            b.y += uy * push;
          }
        }
      }
    }

    // A tiny fixed axial load keeps the settled field under compression. It is
    // deliberately bounded and is followed by another collision pass rather
    // than waiting for convergence.
    const load = 0.0018;
    for (const grain of grains) {
      const projection = (grain.x - centerX) * axisX + (grain.y - centerY) * axisY;
      grain.x -= axisX * projection * load;
      grain.y -= axisY * projection * load;
      confineGrain(grain, width, height);
    }
  }
}

function buildNearContacts(
  grains: readonly JammingGrain[],
  axisX: number,
  axisY: number,
): JammingContact[] {
  const contacts: JammingContact[] = [];
  const grid = buildBuckets(grains, 1.22);

  for (let i = 0; i < grains.length; i++) {
    const a = grains[i];
    const col = Math.floor(a.x / grid.cellSize);
    const row = Math.floor(a.y / grid.cellSize);
    for (let nr = row - 1; nr <= row + 1; nr++) {
      for (let nc = col - 1; nc <= col + 1; nc++) {
        for (const j of grid.buckets.get(bucketKey(nc, nr)) ?? []) {
          if (j <= i) continue;
          const b = grains[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distance = Math.hypot(dx, dy);
          const touchingDistance = a.r + b.r;
          if (distance <= 1e-7 || distance > touchingDistance * 1.22) continue;

          const gapRatio = Math.max(0, distance - touchingDistance) / touchingDistance;
          const proximity = clamp(1 - gapRatio / 0.22, 0, 1);
          const alignment = Math.abs((dx * axisX + dy * axisY) / distance);
          const score = proximity * (0.42 + alignment * 0.58);
          contacts.push({ a: i, b: j, score });
        }
      }
    }
  }
  return contacts;
}

/**
 * Keep threshold-passing contacts only when they belong to a component with
 * at least two edges. A lone strong coincidence is therefore never promoted
 * into a force chain.
 */
export function selectForceChainContacts(
  contacts: readonly JammingContact[],
  threshold: number,
): JammingContact[] {
  const strong = contacts.filter((contact) => contact.score >= threshold);
  const byNode = new Map<number, number[]>();
  for (let edgeIndex = 0; edgeIndex < strong.length; edgeIndex++) {
    const edge = strong[edgeIndex];
    const aEdges = byNode.get(edge.a) ?? [];
    aEdges.push(edgeIndex);
    byNode.set(edge.a, aEdges);
    const bEdges = byNode.get(edge.b) ?? [];
    bEdges.push(edgeIndex);
    byNode.set(edge.b, bEdges);
  }

  const keep = new Uint8Array(strong.length);
  const visited = new Uint8Array(strong.length);
  for (let start = 0; start < strong.length; start++) {
    if (visited[start]) continue;
    const component: number[] = [];
    const stack = [start];
    visited[start] = 1;
    while (stack.length > 0) {
      const edgeIndex = stack.pop()!;
      component.push(edgeIndex);
      const edge = strong[edgeIndex];
      for (const node of [edge.a, edge.b]) {
        for (const next of byNode.get(node) ?? []) {
          if (visited[next]) continue;
          visited[next] = 1;
          stack.push(next);
        }
      }
    }
    if (component.length >= 2) {
      for (const edgeIndex of component) keep[edgeIndex] = 1;
    }
  }
  return strong.filter((_edge, index) => keep[index] === 1);
}

/**
 * Jamming Force-Chain Pack — a compressed bed of relaxed, varied grains. Only
 * near contacts aligned with the compression axis, and belonging to connected
 * multi-contact components, are promoted into bright load-bearing chains.
 */
// scheme-mode: semantic — bg field, subordinate palette grains, and palette-derived force highlights
export const jammingForceChainPack: PatternGenerator = {
  name: 'jamming-force-chain-pack',
  displayName: 'Jamming Force-Chain Pack',
  description:
    'A bounded bed of relaxed varied grains whose sparse connected near-contacts reveal compression-aligned force chains',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const grainCount = Math.round(getParam(options, paramDefs, 'grainCount'));
    const sizeSpread = getParam(options, paramDefs, 'sizeSpread');
    const compressionAngle = getParam(options, paramDefs, 'compressionAngle') * Math.PI / 180;
    const chainThreshold = getParam(options, paramDefs, 'chainThreshold');
    const relaxationPasses = Math.round(getParam(options, paramDefs, 'relaxationPasses'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const {
      effectiveCount,
      cols,
      rows,
      cellWidth: cellW,
      cellHeight: cellH,
      unitSize,
    } = getJammingLayoutMetrics(width, height, grainCount, granularity);
    const maxRadius = Math.max(
      0.45,
      Math.min(unitSize * 0.72, Math.min(width, height) * 0.18),
    );
    const axisX = Math.cos(compressionAngle);
    const axisY = Math.sin(compressionAngle);
    const centerX = width / 2;
    const centerY = height / 2;

    const slots = Array.from({ length: cols * rows }, (_unused, index) => index);
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const swap = slots[i];
      slots[i] = slots[j];
      slots[j] = swap;
    }

    const grains: JammingGrain[] = [];
    for (let i = 0; i < effectiveCount; i++) {
      const slot = slots[i];
      const row = Math.floor(slot / cols);
      const col = slot % cols;
      // Start from a staggered, deliberately overfilled bed rather than a
      // sparse orthogonal coin grid. The fixed slot shuffle still preserves
      // deterministic vacancies, while the stagger and stronger jitter stop a
      // low-count seed from reading as disconnected rows.
      const jitterX = (rand() * 2 - 1) * cellW * 0.16;
      const jitterY = (rand() * 2 - 1) * cellH * 0.16;
      const radiusNoise = rand() * 2 - 1;
      const colorIndex = Math.floor(rand() * fgColors.length);
      let x = (col + 0.5 + ((row & 1) === 1 ? 0.36 : 0)) * cellW + jitterX;
      let y = (row + 0.5) * cellH + jitterY;
      const projection = (x - centerX) * axisX + (y - centerY) * axisY;
      x -= axisX * projection * 0.075;
      y -= axisY * projection * 0.075;
      const r = clamp(
        unitSize * GRAIN_RADIUS_FROM_UNIT * (1 + radiusNoise * sizeSpread),
        0.4,
        maxRadius,
      );
      grains.push({ x, y, r, colorIndex });
    }

    relaxJammingGrains(grains, width, height, relaxationPasses, axisX, axisY);
    const contacts = buildNearContacts(grains, axisX, axisY);
    const chainContacts = selectForceChainContacts(contacts, chainThreshold);

    const paletteColor = (index: number): string => {
      const wrapped = ((index % fgColors.length) + fgColors.length) % fgColors.length;
      return fgColors[wrapped];
    };

    // First lay a dark compression trace beneath the grains. The later bright
    // bridge makes the same sparse graph readable without turning every near
    // contact into an equally weighted triangulation.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < chainContacts.length; i++) {
      const contact = chainContacts[i];
      const a = grains[contact.a];
      const b = grains[contact.b];
      const normalizedLoad = clamp(
        (contact.score - chainThreshold) / Math.max(0.08, 1 - chainThreshold),
        0,
        1,
      );
      const widthScale = Math.max(
        0.7,
        Math.min(a.r, b.r) * (0.12 + normalizedLoad * 0.34),
      );
      const chainColor = paletteColor(a.colorIndex + b.colorIndex + i + 1);
      ctx.strokeStyle = darken(chainColor, 0.38);
      ctx.lineWidth = widthScale * 1.8;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    const grainOrder = Array.from({ length: grains.length }, (_unused, index) => index)
      .sort((a, b) => grains[b].r - grains[a].r || a - b);
    for (const index of grainOrder) {
      const grain = grains[index];
      const color = paletteColor(grain.colorIndex);
      const shadow = Math.max(0.45, grain.r * 0.08);
      ctx.fillStyle = darken(bg, 0.78);
      ctx.beginPath();
      ctx.arc(grain.x + axisX * shadow, grain.y + axisY * shadow, grain.r, 0, TAU);
      ctx.fill();

      const gradient = ctx.createRadialGradient(
        grain.x - axisX * grain.r * 0.28,
        grain.y - axisY * grain.r * 0.28,
        Math.max(0.1, grain.r * 0.08),
        grain.x,
        grain.y,
        grain.r,
      );
      gradient.addColorStop(0, lighten(color, 0.46));
      gradient.addColorStop(0.72, lighten(color, 0.18));
      gradient.addColorStop(1, darken(color, 0.7));
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(grain.x, grain.y, grain.r, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = darken(color, 0.48);
      ctx.lineWidth = Math.max(0.35, grain.r * 0.07);
      ctx.stroke();
    }

    for (let i = 0; i < chainContacts.length; i++) {
      const contact = chainContacts[i];
      const a = grains[contact.a];
      const b = grains[contact.b];
      const chainColor = paletteColor(a.colorIndex + b.colorIndex + i + 1);
      const normalizedLoad = clamp(
        (contact.score - chainThreshold) / Math.max(0.08, 1 - chainThreshold),
        0,
        1,
      );
      const lineWidth = Math.max(
        0.6,
        Math.min(a.r, b.r) * (0.055 + normalizedLoad * 0.27),
      );
      ctx.strokeStyle = lighten(chainColor, 0.28);
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const contactT = a.r / Math.max(1e-7, a.r + b.r);
      const contactX = a.x + dx * contactT;
      const contactY = a.y + dy * contactT;
      ctx.fillStyle = lighten(chainColor, 0.5);
      ctx.beginPath();
      ctx.arc(contactX, contactY, Math.max(0.55, lineWidth * 0.72), 0, TAU);
      ctx.fill();
    }
  },
};
