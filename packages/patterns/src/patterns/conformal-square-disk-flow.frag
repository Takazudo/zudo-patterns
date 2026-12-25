// =============================================================================
//   conformal-square-disk-flow — analytic orthogonal grid deformation
// =============================================================================
// The runtime provides u_resolution, paletteRGB, u_modActive, outColor, and
// patternFragCoord(). u_mapPhase is host-resolved; no shader clock is used.

uniform float u_gridDensity;
uniform float u_granularity;
uniform float u_mappingStrength;
uniform float u_lineWidth;
uniform float u_mapPhase;
uniform vec2 u_logicalResolution;
uniform vec2 u_logicalOffset;

const int CSDF_INVERSE_ITERATIONS = 8;
const float CSDF_TWO_PI = 6.28318530717958647692;
const float CSDF_CARRIER_LIMIT = CSDF_TWO_PI;
const float CSDF_CARRIER_WARP = 1.55;
const float CSDF_VIEW_SCALE = 1.28;
const float CSDF_PREVIEW_GRID_ALPHA = 0.11;
const float CSDF_PREVIEW_BOUNDARY_ALPHA = 0.48;
const float CSDF_MAX_TARGET_RADIUS = 1.205;

vec2 csdfComplexMultiply(vec2 a, vec2 b) {
  return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

vec2 csdfPower4(vec2 z) {
  vec2 squared = csdfComplexMultiply(z, z);
  return csdfComplexMultiply(squared, squared);
}

// w = z - amount*z^5/5 is analytic. Its derivative 1-amount*z^4 is
// nonzero in the open unit disk for every supported amount (< 1).
vec2 csdfConformalMap(vec2 z, float amount) {
  vec2 fourth = csdfPower4(z);
  vec2 fifth = csdfComplexMultiply(fourth, z);
  return z - amount * fifth / 5.0;
}

vec3 csdfInverse(vec2 target, float amount) {
  vec2 z = target;
  for (int iteration = 0; iteration < CSDF_INVERSE_ITERATIONS; iteration++) {
    vec2 mapped = csdfConformalMap(z, amount);
    vec2 f = mapped - target;
    vec2 fourth = csdfPower4(z);
    vec2 derivative = vec2(1.0 - amount * fourth.x, -amount * fourth.y);
    float denominator = max(1e-8, dot(derivative, derivative));
    vec2 stepValue = vec2(
      f.x * derivative.x + f.y * derivative.y,
      f.y * derivative.x - f.x * derivative.y
    ) / denominator;
    float stepLength = length(stepValue);
    if (stepLength > 0.42) stepValue *= 0.42 / stepLength;
    z -= stepValue;
  }
  float residual = length(csdfConformalMap(z, amount) - target);
  return vec3(z, residual);
}

float csdfGridDistance(float coordinate) {
  return abs(fract(coordinate + 0.5) - 0.5);
}

float csdfMapDrive(float mapPhase) {
  float carrierAngle = fract(mapPhase / (2.0 * CSDF_CARRIER_LIMIT)) * CSDF_TWO_PI;
  float carrierSine = sin(carrierAngle);
  float carrierCosine = cos(carrierAngle);
  float warpedAngle = carrierAngle
    + CSDF_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine;
  return sin(warpedAngle);
}

int csdfWrappedSlot(float value, float count, int offset) {
  float wrapped = mod(mod(floor(value), count) + count, count);
  return offset + int(wrapped);
}

vec4 csdfSampleField(
  vec2 target,
  float amount,
  float density,
  float lineWidth,
  float minDim,
  float coordinateScale,
  out float boundaryCoverage
) {
  boundaryCoverage = 0.0;
  if (dot(target, target) > CSDF_MAX_TARGET_RADIUS * CSDF_MAX_TARGET_RADIUS) {
    return vec4(paletteRGB(0), 0.0);
  }
  vec3 inverse = csdfInverse(target, amount);
  vec2 z = inverse.xy;
  float radius = length(z);
  if (radius > 1.002 || inverse.z >= 0.035) {
    return vec4(paletteRGB(0), 0.0);
  }

  vec2 grid = (z + 1.0) * 0.5 * density;
  float distanceX = csdfGridDistance(grid.x);
  float distanceY = csdfGridDistance(grid.y);
  vec2 fourth = csdfPower4(z);
  float derivativeMagnitude = max(
    0.08,
    length(vec2(1.0 - amount * fourth.x, -amount * fourth.y))
  );
  float cellUnitsPerPixel = density * CSDF_VIEW_SCALE * coordinateScale
    / (minDim * derivativeMagnitude);
  float halfLine = max(0.002, lineWidth * 0.5 * cellUnitsPerPixel);
  float antialias = max(0.002, cellUnitsPerPixel * 0.85);
  float verticalCoverage = 1.0 - smoothstep(
    halfLine,
    halfLine + antialias,
    distanceX
  );
  float horizontalCoverage = 1.0 - smoothstep(
    halfLine,
    halfLine + antialias,
    distanceY
  );
  boundaryCoverage = 1.0 - smoothstep(
    halfLine * 0.8,
    halfLine * 0.8 + antialias,
    abs(1.0 - radius) * density * 0.5
  );
  int tintSlot = csdfWrappedSlot(floor(grid.x) + floor(grid.y), 6.0, 1);
  vec3 fieldColor = mix(paletteRGB(0), paletteRGB(tintSlot), 0.075);
  int verticalSlot = csdfWrappedSlot(grid.x, 3.0, 1);
  int horizontalSlot = csdfWrappedSlot(grid.y, 3.0, 4);
  fieldColor = mix(fieldColor, paletteRGB(verticalSlot), verticalCoverage);
  fieldColor = mix(fieldColor, paletteRGB(horizontalSlot), horizontalCoverage);
  if (verticalCoverage > 0.35 && horizontalCoverage > 0.35) {
    fieldColor = mix(
      fieldColor,
      paletteRGB(7),
      min(verticalCoverage, horizontalCoverage)
    );
  }
  fieldColor = mix(fieldColor, paletteRGB(7), boundaryCoverage);
  return vec4(fieldColor, 1.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 logicalFragCoord = fragCoord - u_logicalOffset;
  float minDim = max(1.0, min(u_logicalResolution.x, u_logicalResolution.y));
  vec2 baseTarget = (logicalFragCoord - u_logicalResolution * 0.5)
    / (minDim * 0.5) * CSDF_VIEW_SCALE;
  float strength = clamp(u_mappingStrength, 0.0, 0.95);
  float amount = strength * (0.5 + csdfMapDrive(u_mapPhase) * 0.5);
  float density = clamp(u_gridDensity, 2.0, 160.0);
  vec3 rgb = paletteRGB(0);

  float previewGuideAmount = clamp((u_granularity - 1.0) / 2.0, 0.0, 1.0);
  if (previewGuideAmount > 0.0) {
    float previewBoundaryCoverage;
    float previewDensity = min(160.0, density * u_granularity);
    vec4 previewField = csdfSampleField(
      baseTarget,
      amount,
      previewDensity,
      u_lineWidth,
      minDim,
      1.0,
      previewBoundaryCoverage
    );
    rgb = mix(
      rgb,
      previewField.rgb,
      previewField.a * previewGuideAmount * CSDF_PREVIEW_GRID_ALPHA
    );
    rgb = mix(
      rgb,
      paletteRGB(7),
      previewBoundaryCoverage * previewGuideAmount * CSDF_PREVIEW_BOUNDARY_ALPHA
    );
  }

  float primaryBoundaryCoverage;
  vec4 primaryField = csdfSampleField(
    baseTarget * u_granularity,
    amount,
    density,
    u_lineWidth,
    minDim,
    u_granularity,
    primaryBoundaryCoverage
  );
  if (primaryField.a > 0.0) {
    if (u_modActive == 0.0) {
      rgb = primaryField.rgb;
    } else {
      rgb = primaryField.rgb;
    }
  }

  outColor = vec4(rgb, 1.0);
}
