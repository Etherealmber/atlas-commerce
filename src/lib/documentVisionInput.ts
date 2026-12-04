import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

/** Render up to three PDF pages locally; images sent to the server are bounded. */
export async function prepareDocumentVisionInput(file: File): Promise<string[]> {
  if (file.size > 8 * 1024 * 1024) throw new Error('Fichier trop volumineux (max 8 Mo).');
  if (file.type !== 'application/pdf') {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Format non pris en charge : PDF, JPEG, PNG ou WebP.');
    const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || '')); reader.onerror = () => reject(new Error('Lecture du fichier impossible.')); reader.readAsDataURL(file); });
    return [await renderImage(data)];
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, useSystemFonts: true, disableAutoFetch: true });
  try {
    const pdf = await task.promise;
    if (pdf.numPages < 1 || pdf.numPages > 3) throw new Error('Le PDF doit contenir au maximum 3 pages.');
    const images: string[] = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      const p = await pdf.getPage(page); const base = p.getViewport({ scale: 1 });
      const viewport = p.getViewport({ scale: Math.min(2, 1600 / Math.max(base.width, base.height)) });
      const canvas = document.createElement('canvas'); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Lecture du PDF indisponible.');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await p.render({ canvas, canvasContext: ctx, viewport }).promise;
      images.push(boundedJpeg(canvas)); p.cleanup();
    }
    return images;
  } finally { await task.destroy(); }
}
function boundedJpeg(canvas: HTMLCanvasElement): string {
  for (const q of [0.82, 0.65, 0.45, 0.3]) { const data = canvas.toDataURL('image/jpeg', q); if (data.startsWith('data:image/jpeg;base64,') && data.length <= 1_333_358) return data; }
  throw new Error('Page trop volumineuse après conversion.');
}
function renderImage(data: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image(); image.onerror = () => reject(new Error('Image illisible.'));
    image.onload = () => { try { const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight)); if (!scale || !Number.isFinite(scale)) throw new Error('Image illisible.'); const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale)); const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Traitement de l’image indisponible.'); ctx.fillStyle = '#fff'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.drawImage(image,0,0,canvas.width,canvas.height); resolve(boundedJpeg(canvas)); } catch (e) { reject(e); } }; image.src = data;
  });
}
