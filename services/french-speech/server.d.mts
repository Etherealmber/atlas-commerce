/** Types for the standalone French speech service (not part of the Worker bundle). */
export type R2Signature = { url: string; headers: Record<string, string> };
export function signR2Get(input: {
  account: string;
  bucket: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  date?: Date;
}): R2Signature;
export function authorized(header: string | undefined): boolean;
export function allowed(key: string): boolean;
export function createSpeechServer(): import('node:http').Server;
