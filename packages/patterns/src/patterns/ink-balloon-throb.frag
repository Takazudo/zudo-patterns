// =============================================================================
//   ink-balloon-throb — double-outline balloons throbbing
//   Fukidashi family, animated batch #6 (pgen#3232) — epic pgen#3226
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion.
//
//   NO TIME MATH — motion comes from the host-resolved u_throbPhase uniform.
//   Default 0 ⇒ static output matching the CPU generate() u_modActive==0.0
//   branch.
//
//   VISUAL:
//     A grid of bold DOUBLE-outlined oval balloons (an inner contour nested
//     inside an outer contour) with OPEN (background) interiors. Both contours
//     throb together: r *= 1 + amp*sin(u_throbPhase). The ink band is drawn
//     where EITHER ellipse field (at gap-scaled radii) crosses 1.0.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     pixel-for-pixel: same two ellipse fields, same throb, same hard band test.

// Cell size in pixels (= baseCell / granularity, folded host-side).
uniform float u_cell;
// Outer oval radius as a fraction of the half-cell (pre-throb).
uniform float u_radius;
// Inner contour gap as a fraction of the outer radius (0..1).
uniform float u_gap;
// Outline thickness in normalized ellipse-field units.
uniform float u_stroke;
// Throb amplitude (fraction of radius swing).
uniform float u_amp;
// Host-resolved throb phase in radians. Neutral = 0 → static. NO time math.
uniform float u_throbPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellId = floor(fragCoord / u_cell);
  vec2 inCell = fragCoord - cellId * u_cell;

  float halfCell = u_cell * 0.5;
  float throb = 1.0 + u_amp * sin(u_throbPhase);

  // Outer oval radii (oval: wider than tall).
  float rx = u_radius * halfCell * 1.02 * throb;
  float ry = u_radius * halfCell * 0.82 * throb;

  vec2 p = inCell - vec2(halfCell, halfCell);
  // Outer field (==1 on the outer contour) and inner field (==1 on the inner).
  float outer = sqrt((p.x / rx) * (p.x / rx) + (p.y / ry) * (p.y / ry));
  float inv = 1.0 - u_gap;
  float inner = sqrt((p.x / (rx * inv)) * (p.x / (rx * inv))
                   + (p.y / (ry * inv)) * (p.y / (ry * inv)));

  // Per-cell ink color from cell coords (seed-free for CPU↔GPU parity).
  float h = abs(cellId.x * 0.47 + cellId.y * 0.31);
  int idx = int(mod(floor(h * 7.0), 7.0)) + 1;
  idx = clamp(idx, 1, PALETTE_SIZE - 1);
  vec3 ink = paletteRGB(idx);
  vec3 bg = paletteRGB(0);

  // Distance from the nearer of the two contours, in field units.
  float ringDist = min(abs(outer - 1.0), abs(inner - 1.0));

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard outline threshold, must match CPU generate() exactly.
    rgb = (ringDist < u_stroke) ? ink : bg;
  } else {
    // Animated branch — soften the contour edges for a smoother throb.
    float a = 1.0 - smoothstep(u_stroke * 0.5, u_stroke * 1.5, ringDist);
    rgb = mix(bg, ink, a);
  }

  outColor = vec4(rgb, 1.0);
}
