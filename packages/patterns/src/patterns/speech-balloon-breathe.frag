// =============================================================================
//   speech-balloon-breathe — oval speech balloons gently swelling/contracting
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
//   NO TIME MATH — motion comes from the host-resolved u_breathePhase uniform.
//   The host (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms,
//   so u_breathePhase already holds the per-frame value (radians). Default 0 ⇒
//   static output matching the CPU generate() u_modActive==0.0 branch.
//
//   VISUAL:
//     A pixel-space grid of cells; each cell holds an outlined oval speech
//     balloon with an OPEN (background) interior so photos/text show through.
//     A small tail notch hangs off the lower-left of each oval. The balloon
//     radius breathes: r *= 1 + amp*sin(u_breathePhase). The outline is the thin
//     ring where the ellipse field crosses 1.0.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     pixel-for-pixel. Both paths compute the ellipse field, breathe the radius
//     and hard-threshold the outline band identically (no smoothing).

// Cell size in pixels (= baseCell / granularity, folded host-side).
uniform float u_cell;
// Oval radius as a fraction of half the cell (0..1-ish). Pre-breathe.
uniform float u_radius;
// Outline thickness in normalized ellipse-field units.
uniform float u_stroke;
// Breathing amplitude (fraction of radius swing).
uniform float u_amp;
// Host-resolved breathing phase in radians. Neutral = 0 → static. NO time math.
uniform float u_breathePhase;

const float SBB_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Integer cell index + in-cell position in pixels.
  vec2 cellId = floor(fragCoord / u_cell);
  vec2 inCell = fragCoord - cellId * u_cell;

  // Half-cell center; balloon radii in pixels (oval: wider than tall).
  float halfCell = u_cell * 0.5;
  // Breathe the radius. sin(0) == 0 so phase 0 leaves r at u_radius (static).
  float breathe = 1.0 + u_amp * sin(u_breathePhase);
  float rx = u_radius * halfCell * 1.05 * breathe;
  float ry = u_radius * halfCell * 0.78 * breathe;

  // Ellipse field: 1.0 on the outline, <1 inside, >1 outside.
  vec2 d = (inCell - vec2(halfCell, halfCell)) / vec2(rx, ry);
  float field = sqrt(d.x * d.x + d.y * d.y);

  // Tail: a small round notch below-left of the oval, same outline test.
  vec2 tc = vec2(halfCell - rx * 0.45, halfCell + ry * 0.95);
  float tr = u_cell * 0.12 * breathe;
  vec2 td = (inCell - tc) / vec2(tr, tr);
  float tailField = sqrt(td.x * td.x + td.y * td.y);

  // Per-cell outline color from cell coords (seed-free for CPU↔GPU parity).
  // Mirrors CPU: idx = (floor(|cellId.x*0.5 + cellId.y*0.37|*7) mod 7) + 1.
  float h = abs(cellId.x * 0.5 + cellId.y * 0.37);
  int idx = int(mod(floor(h * 7.0), 7.0)) + 1;
  idx = clamp(idx, 1, PALETTE_SIZE - 1);
  vec3 ink = paletteRGB(idx);
  vec3 bg = paletteRGB(0);

  // Distance from the outline (the |field-1| crossing), in field units.
  float ringDist = min(abs(field - 1.0), abs(tailField - 1.0));

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard outline threshold, must match CPU generate() exactly.
    rgb = (ringDist < u_stroke) ? ink : bg;
  } else {
    // Animated branch — soften the outline edge for a smoother breathing glow.
    float a = 1.0 - smoothstep(u_stroke * 0.5, u_stroke * 1.5, ringDist);
    rgb = mix(bg, ink, a);
  }

  outColor = vec4(rgb, 1.0);
}
