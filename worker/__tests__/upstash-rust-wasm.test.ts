import { expect, it } from 'vitest';
import { upstashRustProtocol } from '../lib/upstashRustWasm';

const wasmIt = process.env.ATLAS_REQUIRE_WASM === '1' ? it : it.skip;

wasmIt('runs Upstash REST command encoding and response validation in the compiled Rust WASM core', () => {
  const rust = upstashRustProtocol();
  const decode = (body: Uint8Array) => new TextDecoder().decode(body);
  expect(decode(rust.buildCommand('PING'))).toBe('["PING"]');
  expect(decode(rust.buildCommand('GET', 'scope|key'))).toBe('["GET","scope|key"]');
  expect(decode(rust.buildCommand('SET', 'k"\\', 'line\n\u0001🙂', 60)))
    .toBe('["SET","k\\"\\\\","line\\n\\u0001🙂","EX",60]');
  expect(decode(rust.buildCommand('EVAL', 'scope|cache:gen', undefined, undefined, 41)))
    .toContain('["EVAL","local current = tonumber(redis.call');
  expect(rust.validateResponse('PING', 200, { result: 'PONG' })).toBe(0);
  expect(rust.validateResponse('GET', 401, null)).toBe(1);
  expect(rust.validateResponse('GET', 302, null)).toBe(2);
  expect(rust.validateResponse('GET', 503, null)).toBe(3);
  expect(rust.validateResponse('SET', 200, { error: 'never surfaced', result: null })).toBe(4);
  expect(rust.validateResponse('GET', 200, { error: 'ERR only' })).toBe(4);
  expect(rust.validateResponse('PING', 200, { result: 'PONG', error: null })).toBe(4);
  expect(rust.validateResponse('PING', 200, { result: 'wrong' })).toBe(5);
});
