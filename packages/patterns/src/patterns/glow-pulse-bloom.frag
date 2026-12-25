// =============================================================================
//   glow-pulse-bloom — pulsing central glow bloom (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords after the pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_pulsePhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate() —
//   same swell, same radial glow falloff, same palette mix.

uniform float u_pulsePhase;   // host-resolved pulse offset (neutral 0 = full glow)
uniform float u_glowRadius;   // glow reach
uniform float u_falloff;      // glow falloff sharpness
uniform float u_granularity;  // B-type zoom — folds into the effective radius

const float GPB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Pulse swell: cos in [0,1], default phase 0 = full strength.
  float swell = 0.65 + 0.35 * cos(u_pulsePhase * GPB_TWO_PI);
  float radius = (u_glowRadius * u_granularity) * swell;

  float r = length(p);
  float norm = r / radius;
  float glow = 1.0 / (1.0 + (norm * norm) * u_falloff);

  float stop = glow * float(PALETTE_SIZE - 1);
  int i0 = int(floor(stop));
  i0 = clamp(i0, 0, PALETTE_SIZE - 1);
  int i1 = clamp(i0 + 1, 0, PALETTE_SIZE - 1);
  float frac = fract(stop);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — same glow mix the CPU generate() computes.
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  } else {
    // Animated branch — identical mix (motion carried by u_pulsePhase).
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  }

  outColor = vec4(rgb, 1.0);
}
