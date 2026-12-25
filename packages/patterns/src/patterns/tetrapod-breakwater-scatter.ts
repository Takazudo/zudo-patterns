import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const MAX_UNITS = 320;
const MAX_FACES_PER_UNIT = 40;
const UNIT_SCALE_FROM_MIN_DIM = 1 / (2.02 * Math.sqrt(0.66));

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'unitCount', label: 'Unit Count', min: 5, max: 32, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'armThickness', label: 'Arm Thickness', min: 0.28, max: 0.56, step: 0.01, defaultValue: 0.43 },
  { type: 'slider', key: 'pileDepth', label: 'Pile Depth', min: 0.25, max: 1.3, step: 0.05, defaultValue: 0.78 },
  { type: 'slider', key: 'viewAngle', label: 'View Angle', min: 22, max: 68, step: 1, defaultValue: 43 },
  { type: 'slider', key: 'shadow', label: 'Cast Shadow', min: 0, max: 1, step: 0.05, defaultValue: 0.62 },
  granularityParam({ min: 0.5, max: 3, step: 0.05 }),
];

export interface TetrapodVec3 {
  x: number;
  y: number;
  z: number;
}

export interface TetrapodFace {
  indices: number[];
  part: 'hub' | 'arm';
  armIndex: number;
}

export interface TetrapodGeometry {
  vertices: TetrapodVec3[];
  faces: TetrapodFace[];
  armDirections: TetrapodVec3[];
  armTips: TetrapodVec3[];
}

export interface ProjectedTetrapodFace {
  points: { x: number; y: number }[];
  depth: number;
  light: number;
  part: 'hub' | 'arm';
  armIndex: number;
  unitIndex: number;
  faceIndex: number;
}

export interface TetrapodProjection {
  faces: ProjectedTetrapodFace[];
  armTips: { x: number; y: number; depth: number }[];
}

export interface TetrapodProjectionOptions {
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  viewAngle: number;
  scale: number;
  centerX: number;
  centerY: number;
  worldZ: number;
  depthBias: number;
  unitIndex?: number;
}

function add(a: TetrapodVec3, b: TetrapodVec3): TetrapodVec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function subtract(a: TetrapodVec3, b: TetrapodVec3): TetrapodVec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function scaleVec(vector: TetrapodVec3, amount: number): TetrapodVec3 {
  return { x: vector.x * amount, y: vector.y * amount, z: vector.z * amount };
}

function dot(a: TetrapodVec3, b: TetrapodVec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: TetrapodVec3, b: TetrapodVec3): TetrapodVec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(vector: TetrapodVec3): TetrapodVec3 {
  const length = Math.max(1e-9, Math.hypot(vector.x, vector.y, vector.z));
  return scaleVec(vector, 1 / length);
}

function orientFace(vertices: TetrapodVec3[], indices: number[]): number[] {
  const a = vertices[indices[0]];
  const b = vertices[indices[1]];
  const c = vertices[indices[2]];
  const normal = cross(subtract(b, a), subtract(c, a));
  const centroid = indices.reduce((sum, index) => add(sum, vertices[index]), { x: 0, y: 0, z: 0 });
  return dot(normal, centroid) >= 0 ? indices : [...indices].reverse();
}

/**
 * A bounded solid mesh with four arms aimed at the vertices of a regular
 * tetrahedron. Pairwise arm-direction dot products are -1/3, which rules out a
 * planar plus even before rotation and projection.
 */
export function buildTetrapodGeometry(armThickness: number): TetrapodGeometry {
  const lowerRadius = Math.sqrt(8 / 9);
  const lowerZ = -1 / 3;
  const armDirections = [
    { x: 0, y: 0, z: 1 },
    { x: lowerRadius, y: 0, z: lowerZ },
    { x: lowerRadius * Math.cos(TAU / 3), y: lowerRadius * Math.sin(TAU / 3), z: lowerZ },
    { x: lowerRadius * Math.cos((TAU * 2) / 3), y: lowerRadius * Math.sin((TAU * 2) / 3), z: lowerZ },
  ];
  const vertices: TetrapodVec3[] = [
    { x: 0.78, y: 0, z: 0 },
    { x: -0.78, y: 0, z: 0 },
    { x: 0, y: 0.78, z: 0 },
    { x: 0, y: -0.78, z: 0 },
    { x: 0, y: 0, z: 0.78 },
    { x: 0, y: 0, z: -0.78 },
  ];
  const faces: TetrapodFace[] = [];
  const hubFaces = [
    [4, 0, 2], [4, 2, 1], [4, 1, 3], [4, 3, 0],
    [5, 2, 0], [5, 1, 2], [5, 3, 1], [5, 0, 3],
  ];
  for (const indices of hubFaces) faces.push({ indices: orientFace(vertices, indices), part: 'hub', armIndex: -1 });

  const thickness = Math.max(0.12, Math.min(0.65, armThickness));
  const armTips: TetrapodVec3[] = [];
  for (let armIndex = 0; armIndex < armDirections.length; armIndex++) {
    const direction = armDirections[armIndex];
    const reference = Math.abs(direction.z) < 0.82 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 };
    const u = normalize(cross(direction, reference));
    const v = normalize(cross(direction, u));
    const baseCenter = scaleVec(direction, 0.4);
    const endCenter = scaleVec(direction, 1.55);
    const baseRadius = thickness * 1.08;
    const endRadius = thickness * 0.72;
    const baseIndices: number[] = [];
    const endIndices: number[] = [];

    // Six-sided tapered arms approximate the heavy circular concrete limbs;
    // four-sided prisms read as timber/beams once several units overlap.
    const armSides = 6;
    for (let side = 0; side < armSides; side++) {
      const angle = Math.PI / 2 + (side * TAU) / armSides;
      const radial = add(scaleVec(u, Math.cos(angle)), scaleVec(v, Math.sin(angle)));
      baseIndices.push(vertices.push(add(baseCenter, scaleVec(radial, baseRadius))) - 1);
      endIndices.push(vertices.push(add(endCenter, scaleVec(radial, endRadius))) - 1);
    }

    for (let side = 0; side < armSides; side++) {
      const next = (side + 1) % armSides;
      const indices = [baseIndices[side], baseIndices[next], endIndices[next], endIndices[side]];
      faces.push({ indices: orientFace(vertices, indices), part: 'arm', armIndex });
    }
    faces.push({ indices: orientFace(vertices, [...endIndices]), part: 'arm', armIndex });
    armTips.push(endCenter);
  }

  return { vertices, faces, armDirections, armTips };
}

function rotateXYZ(point: TetrapodVec3, rx: number, ry: number, rz: number): TetrapodVec3 {
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const x1 = point.x;
  const y1 = point.y * cx - point.z * sx;
  const z1 = point.y * sx + point.z * cx;
  const x2 = x1 * cy + z1 * sy;
  const y2 = y1;
  const z2 = -x1 * sy + z1 * cy;
  return { x: x2 * cz - y2 * sz, y: x2 * sz + y2 * cz, z: z2 };
}

function toCamera(point: TetrapodVec3, elevation: number, worldZ: number, depthBias: number): TetrapodVec3 {
  const sin = Math.sin(elevation);
  const cos = Math.cos(elevation);
  const z = point.z + worldZ;
  return {
    x: point.x,
    y: point.y * sin - z * cos,
    z: point.y * cos + z * sin + depthBias,
  };
}

/** Project and shade one unit; visible faces are always bounded by 40. */
export function projectTetrapodGeometry(
  geometry: TetrapodGeometry,
  options: TetrapodProjectionOptions,
): TetrapodProjection {
  const elevation = (options.viewAngle * Math.PI) / 180;
  const transformed = geometry.vertices.map((vertex) =>
    toCamera(
      rotateXYZ(vertex, options.rotationX, options.rotationY, options.rotationZ),
      elevation,
      options.worldZ,
      options.depthBias,
    ),
  );
  const lightWorld = normalize({ x: -0.56, y: -0.7, z: 0.62 });
  const lightCamera = normalize(toCamera(lightWorld, elevation, 0, 0));
  const unitIndex = options.unitIndex ?? 0;
  const faces: ProjectedTetrapodFace[] = [];

  for (let faceIndex = 0; faceIndex < geometry.faces.length && faces.length < MAX_FACES_PER_UNIT; faceIndex++) {
    const face = geometry.faces[faceIndex];
    const a = transformed[face.indices[0]];
    const b = transformed[face.indices[1]];
    const c = transformed[face.indices[2]];
    const normal = normalize(cross(subtract(b, a), subtract(c, a)));
    if (normal.z <= 0.015) continue;
    const points = face.indices.map((index) => {
      const point = transformed[index];
      const perspective = Math.max(0.72, Math.min(1.38, 6 / (6 - point.z * 0.22)));
      return {
        x: options.centerX + point.x * options.scale * perspective,
        y: options.centerY + point.y * options.scale * perspective,
      };
    });
    const depth = face.indices.reduce((sum, index) => sum + transformed[index].z, 0) / face.indices.length;
    const diffuse = Math.max(0, dot(normal, lightCamera));
    faces.push({
      points,
      depth,
      light: 0.2 + diffuse * 0.8,
      part: face.part,
      armIndex: face.armIndex,
      unitIndex,
      faceIndex,
    });
  }

  const armTips = geometry.armTips.map((tip) => {
    const point = toCamera(
      rotateXYZ(tip, options.rotationX, options.rotationY, options.rotationZ),
      elevation,
      options.worldZ,
      options.depthBias,
    );
    const perspective = Math.max(0.72, Math.min(1.38, 6 / (6 - point.z * 0.22)));
    return {
      x: options.centerX + point.x * options.scale * perspective,
      y: options.centerY + point.y * options.scale * perspective,
      depth: point.z,
    };
  });

  return { faces, armTips };
}

/** Stable painter order: far faces first, with deterministic tie breaks. */
export function sortProjectedTetrapodFaces(faces: ProjectedTetrapodFace[]): ProjectedTetrapodFace[] {
  return [...faces].sort(
    (a, b) => a.depth - b.depth || a.unitIndex - b.unitIndex || a.faceIndex - b.faceIndex,
  );
}

function hash32(seed: number, a: number, b: number): number {
  let value = seed ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return (value ^ (value >>> 16)) >>> 0;
}

function hashUnit(seed: number, a: number, b: number): number {
  return hash32(seed, a, b) / 0x1_0000_0000;
}

interface RenderUnit {
  index: number;
  centerX: number;
  centerY: number;
  worldZ: number;
  scale: number;
  base: string;
  accent: string;
  depth: number;
  faces: ProjectedTetrapodFace[];
}

export interface TetrapodLayoutMetrics {
  effectiveCount: number;
  unitScale: number;
  spreadX: number;
  spreadY: number;
  unitDensity: number;
  centerX: number;
  centerY: number;
  depthNormalization: number;
}

/**
 * Resolve the 2D pile density independently of raster resolution. A MUL
 * oversample render grows both canvas axes and granularity by the same factor,
 * so count grows by factor squared while the original min-dimension-derived
 * unit scale remains constant in pixels at every aspect ratio.
 */
export function getTetrapodLayoutMetrics(
  width: number,
  height: number,
  requestedUnitCount: number,
  granularity: number,
): TetrapodLayoutMetrics {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const safeGranularity = Math.max(0.2, granularity);
  const effectiveCount = Math.max(
    4,
    Math.min(
      MAX_UNITS,
      Math.round(requestedUnitCount * safeGranularity * safeGranularity),
    ),
  );
  const unitScale = Math.max(
    2.8,
    (Math.min(safeWidth, safeHeight) / Math.sqrt(effectiveCount))
      * UNIT_SCALE_FROM_MIN_DIM,
  );
  const area = safeWidth * safeHeight;
  const sceneHeight = safeHeight / safeGranularity;
  return {
    effectiveCount,
    unitScale,
    spreadX: Math.max(unitScale * 2.4, safeWidth * 0.46),
    spreadY: Math.max(unitScale * 1.75, safeHeight * 0.36),
    unitDensity: effectiveCount / area,
    centerX: safeWidth / 2,
    centerY: safeHeight / 2 + sceneHeight * 0.03,
    depthNormalization: sceneHeight,
  };
}

/**
 * Preserve the legacy g=1 camera bias while normalizing offsets against the
 * logical (pre-compensation) scene height. The canvas center, rather than the
 * shifted pile center, is the projection datum: that retained +0.03 scene
 * offset is part of the original perspective as well as the face ordering.
 */
export function getTetrapodDepthBias(
  centerY: number,
  height: number,
  depthNormalization: number,
): number {
  return ((centerY - Math.max(1, height) / 2) / Math.max(Number.EPSILON, depthNormalization)) * 4;
}

export const __tetrapodBreakwaterScatterTestHooks = {
  limits: { maxUnits: MAX_UNITS },
  getLayoutMetrics: getTetrapodLayoutMetrics,
  getDepthBias: getTetrapodDepthBias,
};

/**
 * An irregular depth-sorted pile of genuinely three-dimensional tetrapods.
 * Every unit has four tetrahedrally arranged tapered arms, projected faces,
 * foreshortening, global face sorting and a cast shadow opposite one light.
 */
// scheme-mode: semantic — bg ground + palette-derived concrete faces, occlusion edges and cast shadows
export const tetrapodBreakwaterScatter: PatternGenerator = {
  name: 'tetrapod-breakwater-scatter',
  displayName: 'Tetrapod Breakwater Scatter',
  description: 'Depth-sorted breakwater pile of projected concrete tetrapods with four foreshortened arms, shaded faces, overlap and directional cast shadows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const unitCount = getParam(options, paramDefs, 'unitCount');
    const armThickness = getParam(options, paramDefs, 'armThickness');
    const pileDepth = getParam(options, paramDefs, 'pileDepth');
    const viewAngle = getParam(options, paramDefs, 'viewAngle');
    const shadow = getParam(options, paramDefs, 'shadow');
    const granularity = getParam(options, paramDefs, 'granularity');

    // One unconditional draw seeds every unit attribute. Count changes,
    // clipping and visibility never change later random consumption.
    const layoutSeed = Math.floor(rand() * 0x1_0000_0000) >>> 0;
    // At granularity 1 the control remains literal. A translated 3x render
    // receives granularity 3, so the 2D pile needs nine times as many units to
    // retain the direct render's density and defining unit scale.
    const {
      effectiveCount,
      unitScale,
      spreadX,
      spreadY,
      centerX: pileCenterX,
      centerY: pileCenterY,
      depthNormalization,
    } = getTetrapodLayoutMetrics(width, height, unitCount, granularity);
    const geometry = buildTetrapodGeometry(armThickness);
    const units: RenderUnit[] = [];
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    for (let index = 0; index < effectiveCount; index++) {
      const radius = Math.sqrt((index + 0.35) / effectiveCount);
      const localRadius = Math.min(1, radius * granularity);
      const angle = index * goldenAngle + (hashUnit(layoutSeed, index, 1) * 2 - 1) * 0.34;
      const radialVary = 0.78 + hashUnit(layoutSeed, index, 2) * 0.34;
      const centerX = pileCenterX + Math.cos(angle) * spreadX * radius * radialVary;
      const centerY = pileCenterY + Math.sin(angle) * spreadY * radius * radialVary;
      const worldZ = pileDepth * ((1 - localRadius) * 1.15 + hashUnit(layoutSeed, index, 3) * 0.34);
      const sizeVary = 0.82 + hashUnit(layoutSeed, index, 4) * 0.34;
      const scale = unitScale * sizeVary;
      const colorPick = hash32(layoutSeed, index, 5);
      const base = fgColors[colorPick % Math.max(1, fgColors.length)] ?? bg;
      const accent = fgColors[(colorPick + 1) % Math.max(1, fgColors.length)] ?? base;
      const projection = projectTetrapodGeometry(geometry, {
        // Preserve the recognizable one-up/three-splayed tetrapod stance while
        // still tumbling every unit independently through a bounded tilt.
        rotationX: (hashUnit(layoutSeed, index, 6) * 2 - 1) * 0.72,
        rotationY: (hashUnit(layoutSeed, index, 7) * 2 - 1) * 0.72,
        rotationZ: hashUnit(layoutSeed, index, 8) * TAU,
        viewAngle,
        scale,
        centerX,
        centerY,
        worldZ,
        depthBias: getTetrapodDepthBias(centerY, height, depthNormalization),
        unitIndex: index,
      });
      const depthBias = getTetrapodDepthBias(centerY, height, depthNormalization);
      units.push({
        index,
        centerX,
        centerY,
        worldZ,
        scale,
        base,
        accent,
        depth: depthBias + worldZ * Math.sin((viewAngle * Math.PI) / 180),
        faces: projection.faces,
      });
    }

    const elevation = (viewAngle * Math.PI) / 180;
    const lightWorld = normalize({ x: -0.56, y: -0.7, z: 0.62 });
    const lightScreenY = lightWorld.y * Math.sin(elevation) - lightWorld.z * Math.cos(elevation);
    const lightScreenLength = Math.max(1e-6, Math.hypot(lightWorld.x, lightScreenY));
    const lightScreenX = lightWorld.x / lightScreenLength;
    const lightScreenYN = lightScreenY / lightScreenLength;

    // Shadows sit on the ground beneath the whole globally sorted face pile.
    // Lower screen rows paint later, matching the pile's near/far ordering.
    for (const unit of [...units].sort((a, b) => a.depth - b.depth || a.index - b.index)) {
      if (shadow <= 0) continue;
      const offset = unit.scale * (0.12 + unit.worldZ * 0.18) * shadow;
      ctx.save();
      ctx.translate(
        unit.centerX - lightScreenX * offset,
        unit.centerY - lightScreenYN * offset + unit.scale * 0.32,
      );
      ctx.rotate(-0.2 + (unit.index % 5) * 0.09);
      ctx.fillStyle = darken(lerpColor(bg, unit.base, 0.35), 0.45);
      ctx.globalAlpha = 0.16 + shadow * 0.34;
      ctx.beginPath();
      ctx.ellipse(0, 0, unit.scale * 1.22, unit.scale * 0.43, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Paint whole units back-to-front, and each unit's faces back-to-front.
    // Keeping the face sort local preserves a recognizable four-arm silhouette
    // while nearer units still occlude complete farther units in the pile.
    for (const unit of [...units].sort((a, b) => a.depth - b.depth || a.index - b.index)) {
      // Arms are intersecting solids whose roots terminate inside the hub. A
      // single painter sort would expose those internal root faces as loose
      // beams. Sort each exterior shell back-to-front, then let the central
      // solid mask the four penetrations — the Canvas equivalent of the mesh
      // union a raster 3D renderer would perform before depth testing.
      const orderedFaces = [
        ...sortProjectedTetrapodFaces(unit.faces.filter((face) => face.part === 'arm')),
        ...sortProjectedTetrapodFaces(unit.faces.filter((face) => face.part === 'hub')),
      ];
      for (const face of orderedFaces) {
        if (face.points.length < 3) continue;
        const partBase = face.part === 'hub'
          ? lerpColor(unit.base, unit.accent, 0.34)
          : lerpColor(unit.base, unit.accent, 0.18 + (face.armIndex % 2) * 0.08);
        const darkFace = darken(partBase, 0.34);
        const lightFace = lighten(partBase, 0.42);
        ctx.fillStyle = lerpColor(darkFace, lightFace, face.light);
        ctx.strokeStyle = darken(partBase, 0.28);
        ctx.lineWidth = Math.max(0.35, unit.scale * 0.012);
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(face.points[0].x, face.points[0].y);
        for (let index = 1; index < face.points.length; index++) ctx.lineTo(face.points[index].x, face.points[index].y);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 0.38;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
  },
};
