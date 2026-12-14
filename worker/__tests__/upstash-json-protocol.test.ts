import { describe, expect, it } from 'vitest';
import { upstashJsonProtocol } from '../lib/upstashJsonProtocol';

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('Upstash TypeScript/JSON protocol fallback', () => {
  it('encodes each supported Redis command with the same JSON wire format', () => {
    expect(decode(upstashJsonProtocol.buildCommand('PING'))).toBe('["PING"]');
    expect(decode(upstashJsonProtocol.buildCommand('GET', 'scope|key'))).toBe('["GET","scope|key"]');
    expect(decode(upstashJsonProtocol.buildCommand('SET', 'k"\\', 'line\n\u0001🙂', 60)))
      .toBe('["SET","k\\"\\\\","line\\n\\u0001🙂","EX",60]');
    expect(decode(upstashJsonProtocol.buildCommand('EVAL', 'scope|cache:gen', undefined, undefined, 41)))
      .toContain('["EVAL","local current = tonumber(redis.call');
    expect(decode(upstashJsonProtocol.buildCommand('SET', 'key', 'value', 99_999)))
      .toBe('["SET","key","value","EX",86400]');
    expect(decode(upstashJsonProtocol.buildCommand('EVAL', 'key', undefined, undefined, 0)))
      .toContain('"key",1]');
  });

  it('enforces command input bounds and numeric constraints without requiring WASM', () => {
    expect(() => upstashJsonProtocol.buildCommand('GET', 'k'.repeat(4_097)))
      .toThrow('upstash_cache_rust_command_invalid');
    expect(() => upstashJsonProtocol.buildCommand('SET', 'k', 'v'.repeat(2_000_001), 30))
      .toThrow('upstash_cache_rust_command_invalid');
    expect(() => upstashJsonProtocol.buildCommand('SET', 'k', 'v', Number.POSITIVE_INFINITY))
      .toThrow('upstash_cache_rust_command_invalid');
    expect(() => upstashJsonProtocol.buildCommand('EVAL', 'k', undefined, undefined, Number.MAX_SAFE_INTEGER + 1))
      .toThrow('upstash_cache_rust_command_invalid');
  });

  it('classifies HTTP and Redis JSON responses consistently', () => {
    expect(upstashJsonProtocol.validateResponse('PING', 200, { result: 'PONG' })).toBe(0);
    expect(upstashJsonProtocol.validateResponse('GET', 200, { result: null })).toBe(0);
    expect(upstashJsonProtocol.validateResponse('GET', 401, null)).toBe(1);
    expect(upstashJsonProtocol.validateResponse('GET', 302, null)).toBe(2);
    expect(upstashJsonProtocol.validateResponse('GET', 503, null)).toBe(3);
    expect(upstashJsonProtocol.validateResponse('SET', 200, { result: null, error: null })).toBe(4);
    expect(upstashJsonProtocol.validateResponse('GET', 200, { result: 'value', error: 'ERR' })).toBe(4);
    expect(upstashJsonProtocol.validateResponse('GET', 200, {})).toBe(5);
    expect(upstashJsonProtocol.validateResponse('PING', 200, { result: 'wrong' })).toBe(5);
    expect(upstashJsonProtocol.validateResponse('EVAL', 200, { result: Number.MAX_SAFE_INTEGER + 1 })).toBe(5);
  });
});
