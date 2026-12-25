// =============================================================================
//   sea-surface-sunglint — sparse specular hits on analytic crossing waves
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard library chunks
//   supply the transform, palette, and standard uniforms; do not redeclare them.
//   patternFragCoord() is the transformed pixel-space coordinate.
//
//   Motion is host-resolved in u_wavePhase. No shader-side clock arithmetic.
//   The sea is analytic by design: there are no noise, caustic, or point-field
//   helpers. Exact height derivatives form a surface normal for every glint.

uniform float u_waveFrequency;
uniform float u_crossWave;
uniform float u_glintThreshold;
uniform float u_wavePhase;
uniform float u_oversampleScale;

const float SSS_TWO_PI = 6.28318530717958647692;

float positivePhase(float phase) {
  return fract(phase / SSS_TWO_PI) * SSS_TWO_PI;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 logicalResolution = u_resolution / max(1.0, u_oversampleScale);
  vec2 cropOrigin = (u_resolution - logicalResolution) * 0.5;
  vec2 logicalFragCoord = fragCoord - cropOrigin;
  float shortEdge = min(logicalResolution.x, logicalResolution.y);
  // Raster fragments already arrive at pixel centers; this matches CPU x+0.5.
  vec2 n = (logicalFragCoord - logicalResolution * 0.5) / shortEdge;
  float phase = positivePhase(u_wavePhase);
  float k = u_waveFrequency * SSS_TWO_PI;
  float a = dot(n, vec2(0.91, 0.39)) * k + phase;
  float b = dot(n, vec2(-0.58, 0.81)) * k * 0.73 - phase + 1.13;
  float primary = sin(a);
  float crossing = sin(b);
  float coupledPhase = a * 2.0 + b - 0.47;
  float coupled = sin(coupledPhase);
  float primaryWeight = 0.54;
  float crossingWeight = u_crossWave * 0.3;
  float coupledWeight = u_crossWave * 0.16;
  float waveHeight = primary * primaryWeight
    + crossing * crossingWeight
    + coupled * coupledWeight;
  float height01 = 0.5 + 0.5 * waveHeight / (
    primaryWeight + crossingWeight + coupledWeight
  );

  float amplitude = 0.028 / sqrt(max(0.1, u_waveFrequency));
  float coupledDx = k * (2.0 * 0.91 + 0.73 * -0.58);
  float coupledDy = k * (2.0 * 0.39 + 0.73 * 0.81);
  float dx = amplitude * (
    cos(a) * k * 0.91 * primaryWeight
    + cos(b) * k * 0.73 * -0.58 * crossingWeight
    + cos(coupledPhase) * coupledDx * coupledWeight
  );
  float dy = amplitude * (
    cos(a) * k * 0.39 * primaryWeight
    + cos(b) * k * 0.73 * 0.81 * crossingWeight
    + cos(coupledPhase) * coupledDy * coupledWeight
  );
  vec3 waveNormal = normalize(vec3(-dx, -dy, 1.0));
  vec3 sunViewHalf = normalize(vec3(0.315, -0.405, 0.858));
  float alignment = dot(waveNormal, sunViewHalf);
  float crestGate = smoothstep(0.34, 0.76, height01);
  float targetDx = -0.315 / 0.858;
  float targetDy = 0.405 / 0.858;
  vec2 slopeError = vec2(dx - targetDx, dy - targetDy);
  float acrossError = abs(dot(slopeError, vec2(0.91, 0.39)));
  float tangentError = abs(dot(slopeError, vec2(-0.39, 0.91)));
  float acrossWidth = 0.025 + (0.94 - u_glintThreshold) / 0.26 * 0.1;
  float acrossSpecular = 1.0 - smoothstep(acrossWidth, acrossWidth * 2.1, acrossError);
  float tangentGate = 1.0 - smoothstep(0.55, 0.95, tangentError);
  float normalGate = smoothstep(0.7, 0.84, alignment);
  float specular = acrossSpecular * (0.35 + tangentGate * 0.65) * normalGate;
  float envelopeScale = u_waveFrequency / 9.0;
  vec2 envelope = n * envelopeScale;
  float breakerA = 0.5 + 0.5 * sin(
    envelope.x * 13.7 + envelope.y * 9.1
      + sin(envelope.x * 5.3 - envelope.y * 7.7) * 1.3
  );
  float breakerB = 0.5 + 0.5 * sin(
    envelope.x * -8.3 + envelope.y * 15.1
      + sin(envelope.x * 11.1 + envelope.y * 4.7) * 1.05
  );
  float breakerGate = smoothstep(0.88, 0.98, breakerA * 0.6 + breakerB * 0.4);
  float glint = pow(specular, 1.35) * crestGate * breakerGate;

  vec3 bg = paletteRGB(0);
  vec3 seaAccent = paletteRGB(1);
  float slopeLight = clamp(0.5 + waveNormal.x * -0.31 + waveNormal.y * 0.39, 0.0, 1.0);
  float crossLight = 0.5 + crossing * 0.5;
  float surfaceLight = clamp(
    height01 * 0.48 + slopeLight * 0.34 + crossLight * 0.18,
    0.0,
    1.0
  );
  float seaWeight = 0.1 + surfaceLight * 0.22;
  vec3 sea = vec3(
    bg.r * 0.52 + seaAccent.r * seaWeight,
    bg.g * 0.54 + seaAccent.g * seaWeight,
    bg.b * 0.58 + seaAccent.b * seaWeight
  );

  float colorCoordinate = (a + b) / SSS_TWO_PI * 0.075 + height01 * 0.18;
  float colorFloor = floor(colorCoordinate);
  float wrapped = mod(mod(colorFloor, 7.0) + 7.0, 7.0);
  int paletteIndex = 1 + int(wrapped);
  vec3 glintColor;
  if (u_modActive == 0.0) {
    glintColor = paletteRGB(paletteIndex);
  } else {
    int nextIndex = 1 + (int(wrapped) + 1) % 7;
    glintColor = mix(
      paletteRGB(paletteIndex),
      paletteRGB(nextIndex),
      fract(colorCoordinate)
    );
  }

  outColor = vec4(mix(sea, glintColor, glint), 1.0);
}
