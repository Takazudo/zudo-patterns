// =============================================================================
//   vignette-breath-pulse — breathing radial vignette (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords after the pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_breathPhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate() —
//   same radial ring fold, same palette mix, same vignette darkening.

uniform float u_breathPhase;  // host-resolved ring offset (neutral 0 = static)
uniform float u_ringCount;    // concentric rings from center to edge
uniform float u_vignette;     // edge-darkening strength
uniform float u_granularity;  // B-type zoom — folds into the ring scale

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = length(p);
  float ring = (r * u_granularity) * u_ringCount + u_breathPhase;
  float f = fract(ring);

  float stop = f * float(PALETTE_SIZE);
  int i0 = int(floor(stop)) % PALETTE_SIZE;
  int i1 = (i0 + 1) % PALETTE_SIZE;
  float frac = fract(stop);

  float dark = 1.0 / (1.0 + r * u_vignette);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — same ring mix the CPU generate() computes.
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  } else {
    // Animated branch — identical mix (motion carried by u_breathPhase).
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  }

  outColor = vec4(rgb * dark, 1.0);
}
