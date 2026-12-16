import { spawnSync } from 'node:child_process';

/** Use Cargo's emitted executable paths, including custom CARGO_TARGET_DIR layouts. */
export function buildCargoExamples(args: string[], expected: string[]): Record<string, string> {
  const result = spawnSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--locked', '--message-format=json', ...args], { encoding: 'utf8', timeout: 120000, maxBuffer: 10 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr || `cargo exited ${result.status}`);
  const executables: Record<string, string> = {};
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.reason === 'compiler-artifact' && message.target?.kind?.includes('example') && typeof message.executable === 'string') {
      executables[message.target.name] = message.executable;
    }
  }
  for (const name of expected) if (!executables[name]) throw new Error(`Cargo did not report executable for ${name}`);
  return executables;
}
