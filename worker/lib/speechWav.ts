/** Join complete PCM WAV files as one WAV, rather than concatenating base64 or RIFF files. */
export function joinSpeechWav(files: Uint8Array[]): string | null {
  if (!files.length) return null;
  let format: Uint8Array | null = null;
  const samples: Uint8Array[] = [];
  let total = 0;
  for (const bytes of files) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (i: number) => String.fromCharCode(...bytes.subarray(i, i + 4));
    if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
    let fmt: Uint8Array | null = null;
    let data: Uint8Array | null = null;
    for (let i = 12; i + 8 <= bytes.length;) {
      const declared = v.getUint32(i + 4, true);
      // Groq Orpheus may stream a final data chunk with unknown RIFF/data
      // lengths. Its bounded response body supplies the actual length.
      const streamingData = tag(i) === 'data' && declared === 0xffffffff && v.getUint32(4, true) === 0xffffffff;
      const n = streamingData ? bytes.length - i - 8 : declared;
      if (n > bytes.length - i - 8 || (!streamingData && i + 8 + n + (n & 1) > bytes.length)) return null;
      if (tag(i) === 'fmt ') fmt = bytes.subarray(i + 8, i + 8 + n);
      if (tag(i) === 'data') data = bytes.subarray(i + 8, i + 8 + n);
      i += 8 + n + (n & 1);
    }
    if (!fmt || fmt.length < 16 || !data?.length) return null;
    const f = new DataView(fmt.buffer, fmt.byteOffset, fmt.byteLength);
    // Groq provides uncompressed PCM. Reject incompatible streams.
    if (f.getUint16(0, true) !== 1 || f.getUint16(14, true) !== 16 || !f.getUint16(12, true) || data.length % f.getUint16(12, true)) return null;
    if (format && (format.length !== fmt.length || format.some((x, i) => x !== fmt![i]))) return null;
    format = fmt;
    total += data.length;
    if (total > 12_000_000) return null;
    samples.push(data);
  }
  if (!format) return null;
  const fmtPadding = format.length & 1;
  const dataPadding = total & 1;
  const out = new Uint8Array(12 + 8 + format.length + fmtPadding + 8 + total + dataPadding);
  const v = new DataView(out.buffer);
  const write = (i: number, s: string) => { for (let n = 0; n < s.length; n++) out[i + n] = s.charCodeAt(n); };
  write(0, 'RIFF'); v.setUint32(4, out.length - 8, true); write(8, 'WAVE');
  write(12, 'fmt '); v.setUint32(16, format.length, true); out.set(format, 20);
  let pos = 20 + format.length + fmtPadding;
  write(pos, 'data'); v.setUint32(pos + 4, total, true); pos += 8;
  for (const sample of samples) { out.set(sample, pos); pos += sample.length; }
  let binary = ''; for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode(...out.subarray(i, i + 0x8000));
  return btoa(binary);
}
