// =============================================================================
//   electrostatic-equipotential-drift — signed Coulomb topology in closed motion
// =============================================================================
//
//   Standard chunks provide resolution, hash21, palette, output, modulation,
//   and patternFragCoord(). The explicit u_seedSalt is shared with the CPU
//   fallback. Motion arrives only through u_orbitPhase; charge positions,
//   contours, and null markers all derive from one analytic field.

uniform float u_chargeCount;
uniform float u_contourLevels;
uniform float u_chargeOrbit;
uniform float u_orbitPhase;
uniform float u_domainScale;
uniform float u_guideGranularity;
uniform float u_logicalMinDimension;
uniform float u_seedSalt;

const int EED_MAX_CHARGES = 8;
const float EED_PI = 3.14159265358979323846;
const float EED_TWO_PI = 6.28318530717958647692;

float eedHash(float index, float salt) {
  return hash21(vec2(index + u_seedSalt, salt - u_seedSalt));
}

vec3 eedCharge(float index, float count, float phaseAngle) {
  float fi = index + 1.0;
  float seedRotation = u_seedSalt * EED_TWO_PI * 0.37;
  float angularJitter = (eedHash(fi, 1.0) - 0.5) * 0.34;
  float anchorAngle = EED_TWO_PI * (index / count) + seedRotation + angularJitter;
  float anchorRadius = 0.235 + (eedHash(fi, 2.0) - 0.5) * 0.055;
  float direction = mod(index, 2.0) < 0.5 ? 1.0 : -1.0;
  float orbitAngle = direction * phaseAngle
    + anchorAngle * 1.73
    + eedHash(fi, 3.0) * EED_TWO_PI;
  float orbitRadius = u_chargeOrbit * (0.058 + eedHash(fi, 4.0) * 0.018);
  vec2 position = vec2(
    cos(anchorAngle) * anchorRadius + cos(orbitAngle) * orbitRadius,
    sin(anchorAngle) * anchorRadius * 0.78
      + sin(orbitAngle) * orbitRadius * 0.64
  );
  return vec3(position, direction);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = max(1.0, min(u_resolution.x, u_resolution.y));
  // Host-side u_domainScale is clamped to the canonical granularity minimum.
  // Dividing the domain extent scales every physical landmark together.
  float domainMinDim = minDim / u_domainScale;
  vec2 p = (fragCoord - u_resolution * 0.5) / domainMinDim;
  float count = clamp(floor(u_chargeCount + 0.5), 2.0, float(EED_MAX_CHARGES));
  float phaseAngle = EED_TWO_PI * fract(u_orbitPhase / EED_TWO_PI);

  float potential = 0.0;
  vec2 electricField = vec2(0.0);
  float nearestDistanceSquared = 1e9;
  vec2 nearestDelta = vec2(0.0);
  float nearestSign = 1.0;

  for (int chargeIndex = 0; chargeIndex < EED_MAX_CHARGES; chargeIndex++) {
    float fi = float(chargeIndex);
    if (fi >= count) break;
    vec3 charge = eedCharge(fi, count, phaseAngle);
    vec2 delta = p - charge.xy;
    float distanceSquared = dot(delta, delta);
    float softened = distanceSquared + 0.0012;
    float inverseDistance = inversesqrt(softened);
    potential += charge.z * inverseDistance;
    electricField += charge.z * delta * (inverseDistance / softened);

    if (distanceSquared < nearestDistanceSquared) {
      nearestDistanceSquared = distanceSquared;
      nearestDelta = delta;
      nearestSign = charge.z;
    }
  }

  float boundedPotential = 0.5 + atan(potential * 0.075) / EED_PI;
  float contourCoordinate = boundedPotential * max(1.0, u_contourLevels);
  float contourFraction = fract(contourCoordinate);
  float contourDistance = min(contourFraction, 1.0 - contourFraction);
  float granularityGate = clamp((u_guideGranularity - 1.0) / 2.0, 0.0, 1.0);
  float primaryDomainPixels = u_logicalMinDimension / u_guideGranularity;
  float resolutionGate = clamp((360.0 - primaryDomainPixels) / 160.0, 0.0, 1.0);
  float guideAmount = granularityGate * resolutionGate;
  float fieldMagnitude = length(electricField);
  float nearestDistance = sqrt(nearestDistanceSquared);

  int bucket = 1 + min(5, int(floor(boundedPotential * 6.0)));
  if (contourDistance < 0.064) bucket = 0;
  else if (guideAmount > 0.0) {
    float guideGain = mod(count, 2.0) < 0.5
      ? u_guideGranularity * u_guideGranularity
      : u_guideGranularity;
    float guidePotential = 0.5
      + atan(potential * 0.075 * guideGain) / EED_PI;
    float guideCoordinate = guidePotential * max(1.0, u_contourLevels);
    float guideFraction = fract(guideCoordinate);
    float guideDistance = min(guideFraction, 1.0 - guideFraction);
    if (guideDistance < 0.01 + guideAmount * 0.008) bucket = 0;
  }

  // Low field strength identifies null landmarks; both proximity gates keep
  // them off singular charge discs and out of the asymptotically weak corners.
  bool nullPoint = fieldMagnitude < 5.0
    && nearestDistance > 0.07
    && length(p) < 0.47;
  if (nullPoint) bucket = 7;

  if (nearestDistance < 0.031) {
    bucket = nearestSign > 0.0 ? 7 : 1;
    bool horizontalBar = abs(nearestDelta.y) < 0.0035
      && abs(nearestDelta.x) < 0.014;
    bool verticalBar = nearestSign > 0.0
      && abs(nearestDelta.x) < 0.0035
      && abs(nearestDelta.y) < 0.014;
    if (horizontalBar || verticalBar) bucket = 0;
  }

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
