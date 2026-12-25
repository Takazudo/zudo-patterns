// =============================================================================
//   aurora-wash-flow — flowing aurora curtain wash (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) are prepended — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coords after the layer's pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flowPhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate() —
//   same stacked-sine curtain, same band fold, same palette mix.

uniform float u_flowPhase;     // host-resolved scroll offset (neutral 0 = static)
uniform float u_waveFreq;      // horizontal wave frequency
uniform float u_curtainBands;  // vertical band density of the curtain
uniform float u_granularity;   // B-type zoom — folds into the uv scale

const float AWF_TWO_PI = 6.28318530717958647692;
const float AWF_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x / shortEdge) * u_granularity;
  float uy = (fragCoord.y / shortEdge) * u_granularity;

  // Stacked scrolling sine waves form the curtain height field.
  float wx = ux * u_waveFreq + u_flowPhase;
  float s1 = sin(wx * AWF_TWO_PI);
  float s2 = sin(wx * 2.0 * AWF_PI);
  float wave = s1 * 0.5 + s2 * 0.25;

  float h = (uy + wave) * u_curtainBands;
  float f = fract(h);

  float stop = f * float(PALETTE_SIZE);
  int i0 = int(floor(stop)) % PALETTE_SIZE;
  int i1 = (i0 + 1) % PALETTE_SIZE;
  float frac = fract(stop);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — same curtain mix the CPU generate() computes.
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  } else {
    // Animated branch — identical mix (motion carried by u_flowPhase).
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  }

  outColor = vec4(rgb, 1.0);
}
