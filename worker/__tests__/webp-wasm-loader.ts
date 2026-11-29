import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// jsdom can replace URL with its browser implementation; resolve via Node
// instead so importing the Worker works in both node and browser-like tests.
const require = createRequire(import.meta.url);
const file = require.resolve('@jsquash/webp/codec/enc/webp_enc.wasm');
export default new WebAssembly.Module(readFileSync(file));
