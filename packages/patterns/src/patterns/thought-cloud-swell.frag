// =============================================================================
//   thought-cloud-swell — scalloped thought clouds breathing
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
//   NO TIME MATH — motion comes from the host-resolved u_swellPhase uniform.
//   Default 0 ⇒ static output matching the CPU generate() u_modActive==0.0
//   branch.
//
//   VISUAL:
//     A grid of scalloped thought clouds with OPEN (background) interiors. Each
//     cloud is a circle whose radius is rippled by cos(N*angle) to make the
//     puffy scallop lobes. The cloud breathes: the whole boundary radius scales
//     by 1 + amp*sin(u_swellPhase). The ink band is drawn where the radial
//     field crosses the scalloped boundary.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     pixel-for-pixel: same atan/scallop math, same swell, same hard band test.

// Cell size in pixels (= baseCell / granularity, folded host-side).
uniform float u_cell;
// Base cloud radius as a fraction of the half-cell (pre-swell).
uniform float u_radius;
// Number of scallop lobes around the cloud.
uniform float u_lobes;
// Scallop depth as a fraction of the base radius.
uniform float u_lobeDepth;
// Outline thickness in pixels.
uniform float u_stroke;
// Swell amplitude (fraction of radius swing).
uniform float u_amp;
// Host-resolved swell phase in radians. Neutral = 0 → static. NO time math.
uniform float u_swellPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellId = floor(fragCoord / u_cell);
  vec2 inCell = fragCoord - cellId * u_cell;

  float halfCell = u_cell * 0.5;
  float swell = 1.0 + u_amp * sin(u_swellPhase);

  // Polar coords about the cell center.
  vec2 p = inCell - vec2(halfCell, halfCell);
  float dist = length(p);
  float ang = atan(p.y, p.x);

  // Scalloped boundary radius in pixels: base + cos(N*ang) ripple, then swell.
  float baseR = u_radius * halfCell;
  float scallop = 1.0 + u_lobeDepth * cos(u_lobes * ang);
  float boundary = baseR * scallop * swell;

  // Per-cell ink color from cell coords (seed-free for CPU↔GPU parity).
  float h = abs(cellId.x * 0.33 + cellId.y * 0.52);
  int idx = int(mod(floor(h * 7.0), 7.0)) + 1;
  idx = clamp(idx, 1, PALETTE_SIZE - 1);
  vec3 ink = paletteRGB(idx);
  vec3 bg = paletteRGB(0);

  // Distance from the scalloped boundary, in pixels.
  float ringDist = abs(dist - boundary);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard outline threshold, must match CPU generate() exactly.
    rgb = (ringDist < u_stroke) ? ink : bg;
  } else {
    // Animated branch — soften the scallop edge for a smoother swell.
    float a = 1.0 - smoothstep(u_stroke * 0.5, u_stroke * 1.5, ringDist);
    rgb = mix(bg, ink, a);
  }

  outColor = vec4(rgb, 1.0);
}
