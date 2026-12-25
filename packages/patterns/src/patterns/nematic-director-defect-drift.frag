// =============================================================================
//   nematic-director-defect-drift — signed half-disclination director field
// =============================================================================
// Host-resolved u_defectPhase is the sole motion input. Standard runtime
// chunks provide patternFragCoord(), paletteRGB(), u_resolution, u_modActive,
// and outColor.

uniform float u_directorSpacing;
uniform float u_defectSeparation;
uniform float u_coreRadius;
uniform float u_defectSpatialScale;
uniform float u_defectPhase;

const float ND3_TWO_PI = 6.28318530717958647692;

float nd3CanonicalPhase(float value) {
  float wrapped = mod(mod(value, ND3_TWO_PI) + ND3_TWO_PI, ND3_TWO_PI);
  return wrapped < 0.0000001 || ND3_TWO_PI - wrapped < 0.0000001
    ? 0.0
    : wrapped;
}

void nd3DefectPair(
  float phase,
  float separation,
  float spatialScale,
  out vec2 plusCore,
  out vec2 minusCore
) {
  vec2 pairCenter = vec2(0.055 * cos(phase * 2.0), 0.042 * sin(phase * 2.0))
    * spatialScale;
  vec2 axis = vec2(cos(phase), sin(phase)) * separation * 0.5;
  plusCore = pairCenter + axis;
  minusCore = pairCenter - axis;
}

float nd3DirectorAngle(vec2 point, vec2 plusCore, vec2 minusCore, float phase) {
  vec2 plusDelta = point - plusCore;
  vec2 minusDelta = point - minusCore;
  // Direction is physically undefined at a core, which is hollowed below.
  // Choose zero there explicitly so atan(0,0) cannot vary by GPU driver.
  float plusAngle = dot(plusDelta, plusDelta) < 0.000000000001
    ? 0.0
    : atan(plusDelta.y, plusDelta.x);
  float minusAngle = dot(minusDelta, minusDelta) < 0.000000000001
    ? 0.0
    : atan(minusDelta.y, minusDelta.x);
  // +1/2 and -1/2 charges: a circuit changes theta by +pi and -pi.
  return 0.5 * plusAngle - 0.5 * minusAngle + 0.12 * sin(phase);
}

float nd3LobeStrength(float signValue, float polarAngle, float farField) {
  float director = farField + signValue * 0.5 * polarAngle;
  return pow(abs(cos(director - polarAngle)), 10.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = max(1.0, min(u_resolution.x, u_resolution.y));
  vec2 relative = fragCoord - u_resolution * 0.5;
  float spacing = max(u_directorSpacing, 2.2);
  vec2 nearestCell = floor(relative / spacing + 0.5);
  float phase = nd3CanonicalPhase(u_defectPhase);
  vec2 plusCore;
  vec2 minusCore;
  nd3DefectPair(
    phase,
    max(u_defectSeparation, 0.001),
    max(u_defectSpatialScale, 0.001),
    plusCore,
    minusCore
  );

  float halfLength = spacing * 0.35;
  float halfWidth = max(0.52, spacing * 0.055);
  float bestCoverage = 0.0;
  int bestSlot = 1;

  // A director can cross its nearest grid-cell boundary, so test the fixed 3x3
  // neighborhood. This is a bounded stroke raster, not ridge thresholding.
  for (int rowOffset = -1; rowOffset <= 1; rowOffset++) {
    for (int columnOffset = -1; columnOffset <= 1; columnOffset++) {
      vec2 stroke = (nearestCell + vec2(float(columnOffset), float(rowOffset))) * spacing;
      vec2 normalizedStroke = stroke / minDim;
      float angle = nd3DirectorAngle(normalizedStroke, plusCore, minusCore, phase);
      vec2 director = vec2(cos(angle), sin(angle));
      vec2 local = relative - stroke;
      float parallel = abs(dot(local, director));
      float perpendicular = abs(dot(local, vec2(-director.y, director.x)));
      float signedDistance = max(parallel - halfLength, perpendicular - halfWidth);
      float coverage;
      if (u_modActive == 0.0) {
        coverage = step(signedDistance, 0.0);
      } else {
        coverage = 1.0 - smoothstep(-0.25, 0.85, signedDistance);
      }
      if (coverage > bestCoverage) {
        bestCoverage = coverage;
        float plusDistance = length(normalizedStroke - plusCore);
        float minusDistance = length(normalizedStroke - minusCore);
        bestSlot = plusDistance < u_coreRadius * 2.5
          ? 2
          : (minusDistance < u_coreRadius * 2.5 ? 5 : 1);
      }
    }
  }

  vec3 rgb = mix(paletteRGB(0), paletteRGB(bestSlot), bestCoverage * 0.92);
  vec2 point = relative / minDim;
  float coreRadius = max(u_coreRadius, 0.001);

  for (int defect = 0; defect < 2; defect++) {
    float signValue = defect == 0 ? 1.0 : -1.0;
    vec2 core = defect == 0 ? plusCore : minusCore;
    int fieldSlot = defect == 0 ? 2 : 5;
    int ringSlot = defect == 0 ? 3 : 6;
    vec2 delta = point - core;
    float distanceToCore = length(delta);
    float polarAngle = dot(delta, delta) < 0.000000000001
      ? 0.0
      : atan(delta.y, delta.x);
    float radialBand = smoothstep(coreRadius * 0.65, coreRadius * 1.05, distanceToCore)
      * (1.0 - smoothstep(coreRadius * 2.45, coreRadius * 3.1, distanceToCore));
    float lobe = nd3LobeStrength(signValue, polarAngle, 0.12 * sin(phase));
    rgb = mix(rgb, paletteRGB(fieldSlot), radialBand * lobe * 0.72);

    float ringDistance = abs(distanceToCore - coreRadius * 0.78);
    float ring = 1.0 - smoothstep(coreRadius * 0.1, coreRadius * 0.2, ringDistance);
    rgb = mix(rgb, paletteRGB(ringSlot), ring * 0.92);
    float hollow = 1.0 - smoothstep(coreRadius * 0.36, coreRadius * 0.61, distanceToCore);
    rgb = mix(rgb, paletteRGB(0), hollow * 0.88);
  }

  outColor = vec4(rgb, 1.0);
}
