// =============================================================================
//   lava-blobs — slow lava-lamp blobs with vertical buoyancy
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2552
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `helpers2` chunk provides smin(); `hash` provides hash22().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_risePhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_risePhase already holds the per-frame value.
//     At u_risePhase=0 (neutral) every blob sits at its initial vertical
//     position, so the output matches CPU generate() at risePhase=0.
//
//   VISUAL — distinct from `metaballs`:
//     Few large soft blobs that slowly rise upward with vertical buoyancy,
//     stretch and merge via smin(), then wrap (fract) back to the bottom for a
//     seamless lava-lamp loop. Each blob drifts sideways gently and pulses its
//     radius. The fill is a warm vertical gradient between two palette slots, so
//     blobs read as glowing wax rather than the flat per-blob fills of metaballs.
//     Compared to metaballs: fewer centers, larger radii, slower / vertical-only
//     bulk motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the blob mask uses a hard step() so the GPU output
//     matches the CPU generate() (which uses a hard >= compare). When
//     u_modActive == 1.0 the mask is a smoothstep for anti-aliased, smoothly
//     merging edges during animation.

// Number of lava blobs (after granularity fold). Few & large by design.
uniform float u_count;

// Falloff radius per blob in pixels (after granularity fold). Large → fat,
// slow-merging wax globs.
uniform float u_radius;

// smin blend width in field units — controls how softly blobs fuse and stretch
// into one another as they rise.
uniform float u_blend;

// Already-modulated vertical rise phase in [0,1)-ish units (resolveModulatedParams
// ran host-side). Neutral = 0 → blobs at their initial vertical position. The
// rise wraps via fract() so the column loops seamlessly. NO time math here.
uniform float u_risePhase;

const float LB_PI = 3.14159265358979323846;
const int LB_MAX_COUNT = 12;

// Per-blob current center in pixels for blob index i. Vertical buoyancy: each
// blob rises at its own speed; fract() wraps it from top back to bottom so the
// loop is seamless. Horizontal drift is a gentle sine sway around the anchor.
vec2 lavaBlobCenter(int i, vec2 res) {
  float fi = float(i);
  vec2 ha = hash22(vec2(fi * 1.91 + u_seed * 53.1, fi * 2.73 + u_seed * 97.7));
  vec2 hb = hash22(vec2(fi * 3.17 + u_seed * 19.3, fi * 0.79 + u_seed * 211.9));

  // Horizontal anchor inset from the edges so blobs stay mostly on-canvas.
  float anchorX = (0.12 + ha.x * 0.76) * res.x;

  // Vertical rise: integer-ish cycle count keeps the column loop seamless. Start
  // offset is ha.y so u_risePhase=0 reproduces the static layout. fract() wraps
  // the normalized vertical position into [0,1) → bottom-to-top recirculation.
  float riseSpeed = floor(hb.y * 2.0) + 1.0;          // 1 or 2 loops per cycle
  float vNorm = fract(ha.y + u_risePhase * riseSpeed);
  // Map [0,1) over a range slightly taller than the canvas so blobs ease in/out
  // past the top and bottom edges instead of popping.
  float centerY = (-0.15 + vNorm * 1.3) * res.y;

  // Gentle sideways sway, amplitude scaled to the smaller dimension.
  float sway = sin(u_risePhase * (floor(hb.x * 2.0) + 1.0) * 2.0 * LB_PI
                   + hb.x * 2.0 * LB_PI);
  float centerX = anchorX + sway * (0.04 + hb.x * 0.04) * min(res.x, res.y);

  return vec2(centerX, centerY);
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();
  vec2 res = u_resolution;

  int count = int(u_count);
  count = clamp(count, 1, LB_MAX_COUNT);

  // Accumulate an additive inverse-distance field AND a smin-merged distance so
  // neighbouring blobs visibly stretch and fuse as they rise.
  float field = 0.0;        // sum of inverse-distance falloffs
  float mergedDist = 1.0e9; // smin of all distances (soft merge shaping)

  for (int i = 0; i < LB_MAX_COUNT; i++) {
    if (i >= count) break;
    vec2 c = lavaBlobCenter(i, res);
    float d = length(fragCoord - c);

    float r = u_radius;
    float contrib = (r * r) / (d * d + r * r * 0.15);
    field += contrib;

    // smin folds the raw distances together so close blobs share one soft basin
    // — this is what makes adjacent globs bulge into and stretch toward each
    // other as buoyancy carries them past one another.
    mergedDist = smin(mergedDist, d, u_blend);
  }

  // The merged distance pulls the edge outward where blobs cluster, exaggerating
  // the lava stretch-and-merge.
  float mergeBoost = u_radius / (mergedDist + u_radius);
  float value = field + mergeBoost; // higher inside / between close blobs

  // Threshold: value >= 1.0 is "inside a blob". Static uses a hard step so the
  // GPU matches the CPU hard >= compare; animated uses smoothstep for AA edges.
  float mask;
  if (u_modActive == 0.0) {
    mask = step(1.0, value);
  } else {
    mask = smoothstep(1.0 - 0.30, 1.0 + 0.30, value);
  }

  // Warm vertical gradient fill: glowing wax reads hotter toward the top of the
  // canvas. Mix two foreground palette slots by vertical position so the lava
  // body is not a flat per-blob colour (the key contrast with `metaballs`).
  float t = clamp(fragCoord.y / res.y, 0.0, 1.0);
  vec3 lavaLo = paletteRGB(1);
  vec3 lavaHi = paletteRGB(4);
  vec3 lava = mix(lavaLo, lavaHi, t);

  vec3 bg = paletteRGB(0);
  outColor = vec4(mix(bg, lava, mask), 1.0);
}
