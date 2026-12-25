// =============================================================================
//   tartan-glide-shift — multi-color tartan sett sliding diagonally (animated)
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the sett slides via host-resolved u_slide.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.
//
//   Tartan = a repeating "sett" of colored stripes laid on both axes; warp and
//   weft overlap so each pixel mixes its horizontal-stripe color with its
//   vertical-stripe color. The whole sett slides diagonally over the loop.

uniform float u_cellScale;      // px per stripe unit = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_slide;          // host-resolved sett offset in units (motion carrier)
uniform float u_settSize;       // number of stripe units in one sett repeat

// Sett color sequence — 6 fg indices (0..6) defining the stripe order.
uniform float u_settColors[6];

int settColorAt(int stripe) {
  // stripe already wrapped into [0, settSize). Index the sett sequence, wrapping
  // at 6 entries (the sett array length).
  int k = int(mod(float(stripe), 6.0));
  int fi = int(u_settColors[k]);
  return clamp(fi + 1, 0, PALETTE_SIZE - 1);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  vec2 unit = wp / u_cellScale + vec2(u_slide, u_slide);

  // Stripe index along each axis, wrapped into the sett.
  int sx = int(mod(floor(unit.x), u_settSize));
  int sy = int(mod(floor(unit.y), u_settSize));
  sx = (sx < 0) ? sx + int(u_settSize) : sx;
  sy = (sy < 0) ? sy + int(u_settSize) : sy;

  vec3 warp = paletteRGB(settColorAt(sx));
  vec3 weft = paletteRGB(settColorAt(sy));
  // Overlap weave — average warp and weft for the woven crossing color.
  vec3 rgb = (warp + weft) * 0.5;

  if (u_modActive == 0.0) {
    rgb = (warp + weft) * 0.5;
  }

  outColor = vec4(rgb, 1.0);
}
