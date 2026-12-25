// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   loom-shuttle-glide-pass — plain weave with a gliding shuttle band (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel-space
//   coords. NO TIME MATH — motion comes from host-resolved u_shuttlePass.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must byte-match CPU
//   generate(): same cell grid, same over/under parity, same hard band test.

uniform float u_cells;
uniform float u_shuttlePass;
uniform float u_shuttleWidth;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;
  float v = fragCoord.y / shortEdge;

  float cx = floor(u * u_cells);
  float cy = floor(v * u_cells);

  // Over/under weave parity.
  float over = mod(cx + cy, 2.0);
  float baseBucket = over < 0.5 ? 1.0 : 2.0;

  // Shuttle band centered on u_shuttlePass, wrapping in u.
  float fu = fract(u);
  float du = abs(fu - u_shuttlePass);
  float dist = min(du, 1.0 - du);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard band test, must match CPU generate() exactly.
    float lit = dist < u_shuttleWidth ? 1.0 : 0.0;
    float bucketF = lit > 0.5 ? 4.0 : baseBucket;
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft falloff at the shuttle edge for a smoother glide.
    float lit = 1.0 - smoothstep(u_shuttleWidth * 0.5, u_shuttleWidth, dist);
    int base = int(mod(baseBucket, float(PALETTE_SIZE)));
    base = clamp(base, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(base), paletteRGB(4), lit);
  }

  outColor = vec4(rgb, 1.0);
}