// =============================================================================
//   gingham-fade-weave — gingham weave fading between thread densities (animated)
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the weave fade arrives via host-resolved u_fade.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.
//
//   Gingham = translucent horizontal + vertical thread bands over bg. Where a
//   band lies the color tints toward fg; crossings (both bands) tint twice.

uniform float u_cellScale;      // px per thread cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_fade;           // host-resolved thread opacity 0..1 (motion carrier)
uniform float u_threadFrac;     // fraction of each cell occupied by a thread (0..1)
uniform float u_fgIndex;        // fg index for the thread color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  vec2 cellPos = fract(wp / u_cellScale);

  // A thread covers the first u_threadFrac of each cell on each axis.
  float hThread = step(cellPos.x, u_threadFrac);
  float vThread = step(cellPos.y, u_threadFrac);
  float coverage = hThread + vThread; // 0, 1 (single band) or 2 (crossing)

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1));

  // Per-band tint strength fades with u_fade; crossings tint twice as strongly.
  // Base opacity 0.45 keeps the weave visible even at u_fade=0 (static default).
  float opacity = (0.45 + 0.55 * u_fade);
  float tint = clamp(coverage * 0.5 * opacity, 0.0, 1.0);
  vec3 rgb = mix(bg, fg, tint);

  if (u_modActive == 0.0) {
    rgb = mix(bg, fg, tint);
  }

  outColor = vec4(rgb, 1.0);
}
