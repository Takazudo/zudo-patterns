// =============================================================================
//   kelvin-helmholtz-billow-train — coherent periodic shear-layer billows
// =============================================================================
//
//   User-source half of the assembled shader. Standard library chunks provide
//   resolution, palette, modulation state, output, and patternFragCoord().
//   Motion is host-only: u_flowPhase is already resolved before uniforms are
//   built. This source contains no clock-derived motion.
//
//   The shared interface is inverse-warped through a row of localized,
//   same-signed vortex rotations. That produces repeated curled cat-eyes rather
//   than advected smoke or a scrolling stochastic field.

uniform float u_billowScale;
uniform float u_shearStrength;
uniform float u_curlTightness;
uniform float u_flowPhase;
uniform float u_oversampleScale;

const float KH_TWO_PI = 6.28318530717958647692;

void main() {
  // At identity this is the pixel-center coordinate mirrored by the CPU
  // ImageData loop's explicit (x + 0.5, y + 0.5) samples.
  vec2 fragCoord = patternFragCoord();
  vec2 logicalResolution = u_resolution / max(1.0, u_oversampleScale);
  vec2 cropOrigin = (u_resolution - logicalResolution) * 0.5;
  vec2 logicalFragCoord = fragCoord - cropOrigin;
  float minDim = max(1.0, min(logicalResolution.x, logicalResolution.y));
  vec2 center = logicalResolution * 0.5;

  float phaseTurns = fract(u_flowPhase / KH_TWO_PI);
  float domainX = ((logicalFragCoord.x - center.x) / minDim) * u_billowScale + phaseTurns;
  float domainY = ((logicalFragCoord.y - center.y) / minDim) * u_billowScale;
  float localX = fract(domainX) - 0.5;

  float verticalRadius = 0.54 + u_curlTightness * 0.13;
  float radiusSquared =
      (localX / 0.5) * (localX / 0.5)
      + (domainY / verticalRadius) * (domainY / verticalRadius);
  float envelope = exp(-radiusSquared * (1.05 + 1.65 * u_curlTightness));
  float twist = KH_TWO_PI * 0.62 * u_shearStrength * u_curlTightness * envelope;
  float sourceY = -localX * sin(twist) + domainY * cos(twist);
  sourceY += 0.1 * u_shearStrength * sin(KH_TWO_PI * domainX)
      * exp(-domainY * domainY * 1.8);

  int bucket;
  if (abs(sourceY) < 0.038) {
    bucket = 0;
  } else {
    float layer = clamp(0.5 + sourceY * 0.72, 0.0, 1.0);
    bucket = 1 + min(6, int(floor(layer * 7.0)));
  }

  // Both lanes remain hard-indexed: smoothing the shared separatrix would
  // turn the coherent interface into a smoke-like gradient.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
