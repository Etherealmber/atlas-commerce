// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { isThirdPartyTelemetryNoise } from '../lib/crashReporter';
it('recognizes exact telemetry sources but does not hide application errors or lookalike hosts', () => {
 expect(isThirdPartyTelemetryNoise('https://static.cloudflareinsights.com/beacon.min.js/v1')).toBe(true);
 expect(isThirdPartyTelemetryNoise('/cdn-cgi/zaraz/s.js')).toBe(true);
 expect(isThirdPartyTelemetryNoise('https://evil.example/cdn-cgi/zaraz/s.js')).toBe(false);
 expect(isThirdPartyTelemetryNoise('https://static.cloudflareinsights.com.evil.example/beacon.min.js')).toBe(false);
 expect(isThirdPartyTelemetryNoise('/assets/app.js')).toBe(false);
});
