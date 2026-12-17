import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

// Resolve without a shell. An explicit CARGO override takes precedence and is
// not silently ignored if invalid; otherwise prefer PATH to rustup's default.
export function resolveCargo(env = process.env) {
  const executable = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const usable = (file) => {
    try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; }
  };
  const locate = (name) => {
    if (isAbsolute(name) || name.includes('/') || name.includes('\\')) {
      const path = resolve(name);
      return usable(path) ? path : undefined;
    }
    for (const dir of (env.PATH || '').split(delimiter)) {
      const path = resolve(dir || '.', name);
      if (usable(path)) return path;
    }
    return undefined;
  };
  if (env.CARGO) {
    const cargo = locate(env.CARGO);
    if (!cargo) throw new Error('CARGO does not point to an executable cargo');
    return cargo;
  }
  const cargo = locate(executable);
  if (cargo) return cargo;
  if (env.HOME) {
    const fallback = join(env.HOME, '.cargo', 'bin', executable);
    if (usable(fallback)) return fallback;
  }
  throw new Error('cargo not found in PATH or $HOME/.cargo/bin');
}

export function cargoEnvironment(cargo, env = process.env) {
  return { ...env, PATH: `${dirname(cargo)}${delimiter}${env.PATH || ''}` };
}
