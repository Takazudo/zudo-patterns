/**
 * Type-driven uniform binding for the GPU runtime.
 *
 * The shape of the value in the UniformMap deterministically picks the
 * `gl.uniformN*` call. This is a STABLE CONTRACT — downstream sub-tasks
 * (1.4 GLSL utility library, 1.6 dispatcher, 1.8 marble-drift port) all
 * rely on it to build payloads. Do not silently change shapes later;
 * adding a new shape is fine, repurposing an existing one is not.
 *
 * Binding table (also documented in CLAUDE-adjacent epic spec):
 *
 *   value shape                | GLSL type | gl call
 *   ---------------------------|-----------|---------------------------
 *   number                     | float     | uniform1f
 *   [a, b]            length 2 | vec2      | uniform2f
 *   [a, b, c]         length 3 | vec3      | uniform3f
 *   [a, b, c, d]      length 4 | vec4      | uniform4f
 *   Float32Array      length 8 | float[8]  | uniform1fv (palette case)
 *   Float32Array     length 16 | mat4      | uniformMatrix4fv
 *
 * Behaviour notes:
 *   - `Int32Array` accepted as a future hook for ivec uniforms but
 *     currently not part of the table — minimal core skips it. If a
 *     pattern needs an int uniform today, sub-task 1.4 / consumers can
 *     widen this module deliberately.
 *   - Unknown uniform names (location === null) are SILENTLY SKIPPED.
 *     This matches WebGL's own behaviour when the GLSL compiler optimises
 *     out an unused uniform, and prevents shader edits during HMR (1.5)
 *     from breaking pre-existing render calls.
 *   - `mat3` (length 9) is intentionally not in the table: a Float32Array
 *     of length 9 maps unambiguously to `mat3`, but no current consumer
 *     needs it. We leave the room open by reserving length 9 for mat3
 *     when it is added — see the rejection branch below.
 */

export type UniformValue = number | number[] | Float32Array | Int32Array;
export type UniformMap = Record<string, UniformValue>;

/**
 * Bind every uniform in the map to its location in the given program.
 * Caller MUST have made the program current via `gl.useProgram(program)`
 * before calling this.
 */
export function bindUniforms(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  uniforms: UniformMap,
): void {
  for (const name in uniforms) {
    if (!Object.prototype.hasOwnProperty.call(uniforms, name)) continue;
    const value = uniforms[name] as UniformValue;
    const location = gl.getUniformLocation(program, name);
    // null = uniform is not present (unused / optimised-out). Skip silently
    // so optional uniforms or stale render calls during HMR don't crash.
    if (location === null) continue;
    bindOne(gl, location, name, value);
  }
}

function bindOne(
  gl: WebGL2RenderingContext,
  location: WebGLUniformLocation,
  name: string,
  value: UniformValue,
): void {
  if (typeof value === "number") {
    gl.uniform1f(location, value);
    return;
  }

  if (Array.isArray(value)) {
    switch (value.length) {
      case 2:
        gl.uniform2f(location, value[0]!, value[1]!);
        return;
      case 3:
        gl.uniform3f(location, value[0]!, value[1]!, value[2]!);
        return;
      case 4:
        gl.uniform4f(location, value[0]!, value[1]!, value[2]!, value[3]!);
        return;
      default:
        throw new Error(
          `bindUniforms: number[] uniform "${name}" has length ${value.length}; ` +
            `expected 2, 3, or 4. (Use Float32Array length 8 for palette, length 16 for mat4.)`,
        );
    }
  }

  if (value instanceof Float32Array) {
    switch (value.length) {
      case 8:
        // Palette case — 8 scalar floats. GLSL: `uniform float u_palette[8];`
        // Note: a vec4 palette would be Float32Array length 32; if we ever
        // adopt that shape, add it as a NEW length entry here, never
        // overload the existing one.
        gl.uniform1fv(location, value);
        return;
      case 16:
        gl.uniformMatrix4fv(location, false, value);
        return;
      default:
        throw new Error(
          `bindUniforms: Float32Array uniform "${name}" has length ${value.length}; ` +
            `expected 8 (palette) or 16 (mat4). For vec2/vec3/vec4 use a plain ` +
            `number[] of length 2/3/4. Length 9 is reserved for future mat3; ` +
            `extend bindUniforms with an explicit case before adopting a new shape.`,
        );
    }
  }

  if (value instanceof Int32Array) {
    // Reserved for ivec uniforms in a future sub-task. Throw so a typo
    // (passing Int32Array instead of Float32Array) surfaces immediately
    // rather than silently producing a render with no uniform set.
    throw new Error(
      `bindUniforms: Int32Array uniform "${name}" not yet supported by the minimal core. ` +
        `Use Float32Array for floats, or extend bindUniforms with an explicit shape rule.`,
    );
  }

  throw new Error(
    `bindUniforms: uniform "${name}" has unsupported value type ${typeof value}`,
  );
}
