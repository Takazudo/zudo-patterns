// =============================================================================
//   magnetic-domain-wall-creep — pinned connected wall over fixed domains
// =============================================================================
//
//   Standard chunks provide resolution, hash21, palette, output, modulation,
//   and patternFragCoord(). The explicit u_seedSalt is shared with the CPU
//   fallback. u_fieldPhase is host-resolved; the seeded domain lookup is
//   phase-independent, and only the connected wall changes with field.

uniform float u_domainScale;
uniform float u_wallRoughness;
uniform float u_fieldBias;
uniform float u_fieldPhase;
uniform float u_seedSalt;
uniform float u_oversampleScale;

const float MDW_TWO_PI = 6.28318530717958647692;
const float MDW_CARRIER_LIMIT = 6.2832;
const float MDW_CARRIER_WARP = 1.55;
const float MDW_DEFAULT_FIELD_BIAS = 0.6;

float mdwHash(vec2 cell, float salt) {
  float offset = u_seedSalt + salt;
  return hash21(vec2(cell.x + offset, cell.y - offset));
}

float mdwCarrierField(float fieldPhase) {
  float carrierAngle = fract(fieldPhase / (2.0 * MDW_CARRIER_LIMIT)) * MDW_TWO_PI;
  float carrierSine = sin(carrierAngle);
  float carrierCosine = cos(carrierAngle);
  float warpedAngle = carrierAngle
    + MDW_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine;
  return sin(warpedAngle);
}

float mdwFieldDrive(float fieldBias, float fieldPhase) {
  float lowBiasGain = 1.0 + max(0.0, MDW_DEFAULT_FIELD_BIAS - fieldBias);
  return fieldBias * lowBiasGain * mdwCarrierField(fieldPhase);
}

float mdwWall(float y, float fieldDrive) {
  float rough = u_wallRoughness * (
    0.075 * sin(MDW_TWO_PI * (y * 1.35 + u_seedSalt * 0.61))
      + 0.034 * sin(MDW_TWO_PI * (y * 3.7 + u_seedSalt * 1.17))
      + 0.015 * sin(MDW_TWO_PI * (y * 8.1 + u_seedSalt * 2.03))
  );
  float pinningResponse = 0.115
    + 0.035 * sin(MDW_TWO_PI * (y * 2.15 + u_seedSalt * 0.83));
  return rough + fieldDrive * pinningResponse;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 logicalResolution = u_resolution / max(1.0, u_oversampleScale);
  vec2 cropOrigin = (u_resolution - logicalResolution) * 0.5;
  vec2 logicalFragCoord = fragCoord - cropOrigin;
  float minDim = max(1.0, min(logicalResolution.x, logicalResolution.y));
  vec2 p = (logicalFragCoord - logicalResolution * 0.5) / minDim;
  float fieldDrive = mdwFieldDrive(u_fieldBias, u_fieldPhase);
  float wallX = mdwWall(p.y, fieldDrive);

  vec2 q = p * max(0.1, u_domainScale);
  vec2 baseCell = floor(q);
  float nearestDistanceSquared = 1e9;
  float secondDistanceSquared = 1e9;
  vec2 nearestDelta = vec2(0.0);
  float domainVariant = 0.0;

  // Fixed bounded Voronoi/Worley lookup. No motion value enters the hash, so
  // domains stay put and only reverse after the connected wall crosses them.
  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      vec2 cell = baseCell + vec2(float(ox), float(oy));
      vec2 feature = cell + vec2(
        0.18 + mdwHash(cell, 1.0) * 0.64,
        0.18 + mdwHash(cell, 2.0) * 0.64
      );
      vec2 delta = q - feature;
      float distanceSquared = dot(delta, delta);
      if (distanceSquared < nearestDistanceSquared) {
        secondDistanceSquared = nearestDistanceSquared;
        nearestDistanceSquared = distanceSquared;
        nearestDelta = delta;
        domainVariant = min(2.0, floor(mdwHash(cell, 3.0) * 3.0));
      } else if (distanceSquared < secondDistanceSquared) {
        secondDistanceSquared = distanceSquared;
      }
    }
  }

  bool leftOfWall = p.x < wallX;
  float direction = leftOfWall ? 1.0 : -1.0;
  int bucket = leftOfWall
    ? 4 + int(domainVariant)
    : 1 + int(domainVariant);

  bool onDomainBoundary = secondDistanceSquared - nearestDistanceSquared < 0.052;
  if (onDomainBoundary) bucket = 0;

  float orientedX = nearestDelta.x * direction;
  bool shaft = abs(nearestDelta.y) < 0.026
    && orientedX > -0.22
    && orientedX < 0.18;
  bool arrowHead = orientedX > 0.08
    && orientedX < 0.28
    && abs(abs(nearestDelta.y) - (0.28 - orientedX) * 0.58) < 0.028;
  if (shaft || arrowHead) bucket = 0;

  if (abs(p.x - wallX) < 0.013 + u_wallRoughness * 0.0025) bucket = 7;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
