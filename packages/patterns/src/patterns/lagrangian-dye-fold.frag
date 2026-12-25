// =============================================================================
//   lagrangian-dye-fold — reversible area-preserving periodic dye folding
// =============================================================================
//
//   User-source half of the assembled shader. Standard library chunks provide
//   resolution, palette, modulation state, output, and patternFragCoord().
//   u_foldPhase is resolved entirely by the host.
//
//   Every fold below is a pair of sinusoidal shears on a torus. Each shear has
//   determinant one, so their composition preserves area and has an explicit
//   inverse. Crisp source lamellae therefore stretch and fold without becoming
//   an unconstrained non-closing distortion.

uniform float u_stripeDensity;
uniform float u_foldStrength;
uniform float u_foldCount;
uniform float u_foldPhase;
uniform float u_oversampleScale;

const int LDF_MAX_FOLDS = 8;
const float LDF_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 logicalResolution = u_resolution / max(1.0, u_oversampleScale);
  vec2 cropOrigin = (u_resolution - logicalResolution) * 0.5;
  vec2 logicalFragCoord = fragCoord - cropOrigin;
  float minDim = max(1.0, min(logicalResolution.x, logicalResolution.y));
  vec2 q = fract((logicalFragCoord - logicalResolution * 0.5) / minDim + 0.5);
  float phaseTurns = fract(u_foldPhase / LDF_TWO_PI);
  float amplitude = 0.075 * u_foldStrength;
  int foldCount = clamp(int(floor(u_foldCount + 0.5)), 1, LDF_MAX_FOLDS);

  for (int fold = 0; fold < LDF_MAX_FOLDS; fold++) {
    if (fold >= foldCount) break;
    float yAngle = LDF_TWO_PI * (q.x + phaseTurns + float(fold) * 0.17320508);
    q.y = fract(q.y - amplitude * sin(yAngle));
    float xAngle = LDF_TWO_PI * (q.y - phaseTurns + float(fold) * 0.27182818);
    q.x = fract(q.x - amplitude * sin(xAngle));
  }

  float stripePosition = q.y * u_stripeDensity;
  float withinStripe = fract(stripePosition);
  float edgeDistance = min(withinStripe, 1.0 - withinStripe);
  int stripeIndex = int(floor(stripePosition));
  int bucket = edgeDistance < 0.085
      ? 0
      : 1 + int(mod(float(stripeIndex), 7.0));

  // Hard material bands are intentional in both branches: interpolation
  // would erase the fine-lamella reading that distinguishes this from marble.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
