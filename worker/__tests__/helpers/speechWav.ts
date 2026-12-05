export function wav(samples = 80, sampleRate = 22050): Uint8Array {
  const data = new Uint8Array(44 + samples); const view = new DataView(data.buffer);
  const put = (i: number, s: string) => { for (let n = 0; n < s.length; n++) data[i + n] = s.charCodeAt(n); };
  put(0, 'RIFF'); view.setUint32(4, data.length - 8, true); put(8, 'WAVE'); put(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, samples, true); data.fill(10, 44);
  return data;
}
