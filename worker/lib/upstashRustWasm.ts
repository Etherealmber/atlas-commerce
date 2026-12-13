export type UpstashCommand = 'PING' | 'GET' | 'SET' | 'EVAL';
export type UpstashRustResultCode = 0 | 1 | 2 | 3 | 4 | 5;

/** Worker-side host for the Rust protocol ABI. HTTP itself is Cloudflare fetch. */
export interface UpstashRustProtocol {
  buildCommand(command: UpstashCommand, key?: string, value?: string, ttlSeconds?: number, minimum?: number): Uint8Array;
  validateResponse(command: UpstashCommand, status: number, payload: unknown): UpstashRustResultCode;
}

type RustExports = {
  memory: WebAssembly.Memory;
  ur_abi_version: () => number;
  ur_alloc: (byteLength: number) => number;
  ur_dealloc: (pointer: number, byteLength: number) => void;
  ur_build_command: (
    op: number,
    keyPtr: number,
    keyLength: number,
    valuePtr: number,
    valueLength: number,
    ttlSeconds: number,
    minimum: number,
    outputPtr: number,
    outputCapacity: number,
  ) => number;
  ur_validate_response: (
    op: number,
    status: number,
    parsedObject: number,
    hasResult: number,
    hasError: number,
    resultKind: number,
    resultPtr: number,
    resultLength: number,
  ) => number;
};

const COMMANDS: Record<UpstashCommand, number> = { PING: 1, GET: 2, SET: 3, EVAL: 4 };
const ABI_VERSION = 1;
const encoder = new TextEncoder();

type WasmModuleMap = Record<string, WebAssembly.Module | { default?: WebAssembly.Module }>;
let moduleLoadAttempted = false;
let rustProtocol: UpstashRustProtocol | null = null;
let testProtocol: UpstashRustProtocol | null = null;

function loadBundledWasmModules(): WasmModuleMap {
  try {
    return import.meta.glob('../wasm/atlas_upstash_core.wasm', { eager: true, import: 'default' }) as WasmModuleMap;
  } catch {
    return {};
  }
}

function bundledModule(): WebAssembly.Module | null {
  const entries = Object.values(loadBundledWasmModules());
  for (const entry of entries) {
    if (entry instanceof WebAssembly.Module) return entry;
    if (entry && typeof entry === 'object' && entry.default instanceof WebAssembly.Module) return entry.default;
  }
  return null;
}

function createWasmProtocol(exports: RustExports): UpstashRustProtocol {
  const allocBytes = (bytes: Uint8Array): number => {
    if (!bytes.length) return 0;
    const pointer = Number(exports.ur_alloc(bytes.length));
    if (!Number.isSafeInteger(pointer) || pointer <= 0) throw new Error('upstash_cache_rust_core_allocation_failed');
    new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
    return pointer;
  };

  return {
    buildCommand(command, key = '', value = '', ttlSeconds = 0, minimum = 0) {
      const keyBytes = encoder.encode(key);
      const valueBytes = encoder.encode(value);
      let keyPtr = 0;
      let valuePtr = 0;
      let outputPtr = 0;
      let capacity = 6 * (keyBytes.byteLength + valueBytes.byteLength) + 1_024;
      try {
        keyPtr = allocBytes(keyBytes);
        valuePtr = allocBytes(valueBytes);
        outputPtr = Number(exports.ur_alloc(capacity));
        if (!Number.isSafeInteger(outputPtr) || outputPtr <= 0) throw new Error('upstash_cache_rust_core_allocation_failed');

        let length = Number(exports.ur_build_command(
          COMMANDS[command], keyPtr, keyBytes.byteLength, valuePtr, valueBytes.byteLength,
          ttlSeconds, minimum, outputPtr, capacity,
        ));
        if (length > capacity) {
          exports.ur_dealloc(outputPtr, capacity);
          outputPtr = 0;
          capacity = length;
          outputPtr = Number(exports.ur_alloc(capacity));
          if (!Number.isSafeInteger(outputPtr) || outputPtr <= 0) throw new Error('upstash_cache_rust_core_allocation_failed');
          length = Number(exports.ur_build_command(
            COMMANDS[command], keyPtr, keyBytes.byteLength, valuePtr, valueBytes.byteLength,
            ttlSeconds, minimum, outputPtr, capacity,
          ));
        }
        if (!Number.isSafeInteger(length) || length <= 0 || length > capacity) {
          throw new Error('upstash_cache_rust_command_invalid');
        }
        // Rust may grow WASM memory while constructing the command; always read the current buffer.
        return new Uint8Array(exports.memory.buffer, outputPtr, length).slice();
      } finally {
        if (keyPtr) exports.ur_dealloc(keyPtr, keyBytes.byteLength);
        if (valuePtr) exports.ur_dealloc(valuePtr, valueBytes.byteLength);
        if (outputPtr) exports.ur_dealloc(outputPtr, capacity);
      }
    },

    validateResponse(command, status, rawPayload) {
      const payload = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
        ? rawPayload as Record<string, unknown>
        : null;
      const hasResult = !!payload && Object.prototype.hasOwnProperty.call(payload, 'result');
      const result = payload?.result;
      const resultKind = result === null ? 0
        : typeof result === 'string' ? 1
          : typeof result === 'number' ? 2 : 3;
      const resultBytes = encoder.encode(
        resultKind === 1 ? result as string
          : resultKind === 2 && Number.isFinite(result) ? String(result) : '',
      );
      const resultPtr = allocBytes(resultBytes);
      try {
        const code = Number(exports.ur_validate_response(
          COMMANDS[command],
          Math.max(0, Math.floor(status)),
          payload ? 1 : 0,
          hasResult ? 1 : 0,
          payload && Object.prototype.hasOwnProperty.call(payload, 'error') ? 1 : 0,
          resultKind,
          resultPtr,
          resultBytes.byteLength,
        ));
        return code >= 0 && code <= 5 ? code as UpstashRustResultCode : 5;
      } finally {
        if (resultPtr) exports.ur_dealloc(resultPtr, resultBytes.byteLength);
      }
    },
  };
}

function loadRustProtocol(): UpstashRustProtocol | null {
  if (moduleLoadAttempted) return rustProtocol;
  moduleLoadAttempted = true;
  const module = bundledModule();
  if (!module) return null;
  try {
    if (WebAssembly.Module.imports(module).length !== 0) return null;
    const instance = new WebAssembly.Instance(module, {});
    const exports = instance.exports as unknown as RustExports;
    if (
      !(exports.memory instanceof WebAssembly.Memory) ||
      typeof exports.ur_abi_version !== 'function' ||
      typeof exports.ur_alloc !== 'function' ||
      typeof exports.ur_dealloc !== 'function' ||
      typeof exports.ur_build_command !== 'function' ||
      typeof exports.ur_validate_response !== 'function' ||
      Number(exports.ur_abi_version()) !== ABI_VERSION
    ) return null;
    rustProtocol = createWasmProtocol(exports);
    return rustProtocol;
  } catch {
    return null;
  }
}

export function upstashRustProtocol(): UpstashRustProtocol {
  if (testProtocol) return testProtocol;
  const protocol = loadRustProtocol();
  if (!protocol) throw new Error('upstash_cache_rust_core_unavailable');
  return protocol;
}

export function upstashRustProtocolReady(): boolean {
  return !!testProtocol || !!loadRustProtocol();
}

/** Test-only injection seam; production has no TypeScript fallback implementation. */
export function installUpstashRustProtocolForTest(protocol: UpstashRustProtocol): () => void {
  const previous = testProtocol;
  testProtocol = protocol;
  return () => { testProtocol = previous; };
}
