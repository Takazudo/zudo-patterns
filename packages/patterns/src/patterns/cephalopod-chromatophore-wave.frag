// =============================================================================
//   cephalopod-chromatophore-wave — fixed pigments with changing cell area
// =============================================================================
// Standard chunks provide paletteRGB(), patternFragCoord(), u_resolution,
// u_seed, u_modActive, and outColor. No shader-local time source is used.

uniform float u_cellScale;
uniform float u_waveLength;
uniform float u_expansionRange;
uniform float u_camouflagePhase;

const float CCW_TWO_PI = 6.28318530717958647692;

float ccwPaletteLayoutSeed() {
  vec3 rgb = floor(paletteRGB(1) * 255.0 + 0.5);
  return floor(rgb.r / 16.0) * 256.0
    + floor(rgb.g / 16.0) * 16.0
    + floor(rgb.b / 16.0);
}

float ccwHash(vec2 cell, float salt, float layoutSeed) {
  // Shared integer avalanche hash: CPU mirror is cephalopodCellHash().
  return hash33(vec3(cell, layoutSeed + salt * 4096.0)).x;
}

void ccwNearestCell(
  vec2 q,
  float layoutSeed,
  out vec2 nearestCell,
  out vec2 nearestCenter,
  out vec2 nearestDelta
) {
  vec2 baseCell = floor(q);
  float nearestDistanceSquared = 1e9;
  nearestCell = baseCell;
  nearestCenter = baseCell + vec2(0.5);
  nearestDelta = q - nearestCenter;

  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      vec2 cell = baseCell + vec2(float(ox), float(oy));
      vec2 center = cell + vec2(
        0.2 + ccwHash(cell, 1.0, layoutSeed) * 0.6,
        0.2 + ccwHash(cell, 2.0, layoutSeed) * 0.6
      );
      vec2 delta = q - center;
      float distanceSquared = dot(delta, delta);
      if (distanceSquared < nearestDistanceSquared) {
        nearestDistanceSquared = distanceSquared;
        nearestCell = cell;
        nearestCenter = center;
        nearestDelta = delta;
      }
    }
  }
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = max(1.0, min(u_resolution.x, u_resolution.y));
  // patternFragCoord() is already evaluated at the transformed pixel center.
  // Adding another half pixel would offset this field from the CPU x+0.5 path.
  vec2 q = (fragCoord - u_resolution * 0.5)
    * (max(0.001, u_cellScale) / minDim);
  float layoutSeed = ccwPaletteLayoutSeed();

  vec2 nearestCell;
  vec2 nearestCenter;
  vec2 nearestDelta;
  ccwNearestCell(q, layoutSeed, nearestCell, nearestCenter, nearestDelta);

  float pigmentHash = ccwHash(nearestCell, 3.0, layoutSeed);
  float shapePhaseA = ccwHash(nearestCell, 4.0, layoutSeed) * CCW_TWO_PI;
  float shapePhaseB = ccwHash(nearestCell, 5.0, layoutSeed) * CCW_TWO_PI;
  float variant = floor(ccwHash(nearestCell, 6.0, layoutSeed) * 3.0);
  float waveCoordinate = dot(nearestCenter, vec2(0.82, 0.57))
    / max(0.001, u_waveLength);
  float carrierTurn = fract(u_camouflagePhase / CCW_TWO_PI);
  float wave = 0.5 + 0.5 * cos(
    carrierTurn * CCW_TWO_PI - CCW_TWO_PI * waveCoordinate
  );

  // Only this physical boundary receives phase. Palette selection below is a
  // fixed function of nearestCell, so motion expands/contracts real coverage.
  float radius = 0.12 + u_expansionRange * (0.055 + 0.245 * wave);
  float angle = atan(nearestDelta.y, nearestDelta.x);
  float irregularity = 1.0
    + 0.14 * sin(angle * (5.0 + variant) + shapePhaseA)
    + 0.075 * sin(angle * (8.0 + variant) + shapePhaseB);
  float boundary = radius * irregularity;
  float distanceToCenter = length(nearestDelta);
  float antiAlias = min(
    0.09,
    max(0.012, (u_cellScale / minDim) * 0.42)
  );
  float coverage = 1.0 - smoothstep(
    boundary - antiAlias,
    boundary + antiAlias,
    distanceToCenter
  );

  float skinAmount = 0.22 + 0.055 * (
    0.5 + 0.5 * sin(q.x * 0.73 + q.y * 0.41 + 0.37)
  );
  vec3 skin = mix(paletteRGB(0), paletteRGB(1), skinAmount);
  int pigmentSlot = 2 + min(5, int(floor(pigmentHash * 6.0)));
  vec3 pigment = paletteRGB(pigmentSlot);
  float pigmentStrength = 0.78 + pigmentHash * 0.18;
  vec3 rgb = mix(skin, pigment, coverage * pigmentStrength);

  if (u_modActive == 0.0) {
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
