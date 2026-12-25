// =============================================================================
//   wire-octahedron — spinning wireframe-projected octahedron (animated)
//   Batch 34 wireframe projected solids
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. helpers2 provides rot2(). The `transform` chunk provides
//   patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_spinPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both rotate the 6 base verts by u_spinPhase, project,
//     and bucket the min edge distance with the same hard step().

// Tile size in pixels = BASE_TILE / granularity.
uniform float u_tile;
// Projected solid size in pixels = BASE_SOLID * granularity.
uniform float u_solid;
// Edge half-width (glow radius) in pixels = lineWidth slider (def 2.2).
uniform float u_lineWidth;
// Camera Z distance for the perspective divide = camZ slider (def 3.0).
uniform float u_camZ;
// Already-modulated spin phase in radians. Neutral = 0 -> static output.
uniform float u_spinPhase;

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

vec3 spin3(vec3 p, float ph) {
  vec2 xz = rot2(ph) * vec2(p.x, p.z);
  p.x = xz.x; p.z = xz.y;
  vec2 yz = rot2(ph * 0.7) * vec2(p.y, p.z);
  p.y = yz.x; p.z = yz.y;
  return p;
}

vec2 proj(vec3 p) {
  return p.xy / (u_camZ - p.z);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 cell = mod(fragCoord, u_tile) - 0.5 * u_tile;

  // 6 octahedron vertices: ±X, ±Y, ±Z.
  vec3 v[6];
  v[0] = vec3( 1.0,  0.0,  0.0);
  v[1] = vec3(-1.0,  0.0,  0.0);
  v[2] = vec3( 0.0,  1.0,  0.0);
  v[3] = vec3( 0.0, -1.0,  0.0);
  v[4] = vec3( 0.0,  0.0,  1.0);
  v[5] = vec3( 0.0,  0.0, -1.0);

  vec2 p2d[6];
  for (int i = 0; i < 6; i++) {
    p2d[i] = proj(spin3(v[i], u_spinPhase)) * u_solid;
  }

  // 12 edges: every axis vertex links to the 4 non-opposite vertices.
  int e0[12]; int e1[12];
  e0[0]=0; e1[0]=2; e0[1]=0; e1[1]=3; e0[2]=0; e1[2]=4; e0[3]=0; e1[3]=5;
  e0[4]=1; e1[4]=2; e0[5]=1; e1[5]=3; e0[6]=1; e1[6]=4; e0[7]=1; e1[7]=5;
  e0[8]=2; e1[8]=4; e0[9]=4; e1[9]=3; e0[10]=3; e1[10]=5; e0[11]=5; e1[11]=2;

  float d = 1e9;
  for (int i = 0; i < 12; i++) {
    d = min(d, segDist(cell, p2d[e0[i]], p2d[e1[i]]));
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard step, must match CPU generate() exactly.
    float on = step(d, u_lineWidth);
    rgb = mix(bg, paletteRGB(1), on);
  } else {
    // Animated branch — smooth neon glow falloff.
    float glow = 1.0 - smoothstep(0.0, u_lineWidth * 2.0, d);
    rgb = mix(bg, paletteRGB(1), glow);
  }

  outColor = vec4(rgb, 1.0);
}
