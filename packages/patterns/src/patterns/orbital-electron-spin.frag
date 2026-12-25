// =============================================================================
//   orbital-electron-spin — Bohr-model electron shells (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coordinates.
//
//   NO TIME MATH — motion comes from host-resolved u_spinPhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_shellCount;  // shells * granularity
uniform float u_spinPhase;   // host-resolved angular spin (neutral 0)
uniform float u_electrons;   // electrons per shell
uniform float u_dotSize;     // electron dot angular half-width

const float OES_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = sqrt(p.x * p.x + p.y * p.y);
  float angle = atan(p.y, p.x);

  float rScaled = r * u_shellCount;
  float shellIdx = floor(rScaled);
  float shellFrac = rScaled - shellIdx;

  float ringDist = abs(shellFrac - 0.5);
  float onRing = ringDist > 0.42 ? 1.0 : 0.0;

  float ang01 = angle / OES_TWO_PI + 0.5;
  float spun = ang01 + u_spinPhase + shellIdx * 0.13;
  float slot = spun * u_electrons;
  float slotFrac = slot - floor(slot);
  float angDist = abs(slotFrac - 0.5);
  float onElectron =
    (angDist > (0.5 - u_dotSize) && ringDist > 0.25) ? 1.0 : 0.0;

  // Bucket selection — bucket 0 = background. Mirrors CPU generate().
  int bucket = 0;
  if (onElectron > 0.5) {
    bucket = int(mod(shellIdx + 2.0, float(PALETTE_SIZE)));
  } else if (onRing > 0.5) {
    bucket = int(mod(shellIdx + 1.0, float(PALETTE_SIZE)));
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: this pattern uses hard palette buckets in BOTH the
  // static and animated paths (the spin carrier already produces smooth motion
  // by advancing electron angular slots), so the branch resolves to the same
  // bucket either way. The explicit gate keeps the static branch a literal
  // byte-match of CPU generate() and documents the parity contract.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
