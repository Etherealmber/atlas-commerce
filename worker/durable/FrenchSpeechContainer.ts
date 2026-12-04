/** Private singleton. It is never exposed through a public HTTP route. */
export class FrenchSpeechContainer {
  private starting?: Promise<void>;
  private monitoring?: Promise<void>;
  constructor(private readonly state: DurableObjectState) {
    if (state.container?.running) {
      void state.blockConcurrencyWhile(() => state.container!.setInactivityTimeout(60_000));
      this.monitor();
    }
  }
  private monitor() {
    if (this.monitoring || !this.state.container) return;
    this.monitoring = this.state.container.monitor().catch(() => {
      // Never log user text or provider output.
      console.error('[french-speech] container exited unexpectedly');
    }).finally(() => { this.monitoring = undefined; });
    this.state.waitUntil(this.monitoring);
  }
  private async ready() {
    const container = this.state.container;
    if (!container) throw new Error('Piper container unavailable');
    if (!container.running) container.start({ enableInternet: false });
    this.monitor();
    await container.setInactivityTimeout(60_000);
    for (let i = 0; i < 100; i++) {
      try {
        const response = await container.getTcpPort(8080).fetch('http://container/health', { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.ok) return;
      } catch { /* Waiting for the container to listen. */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('Piper container startup timed out');
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/synthesize') return new Response(null, { status: 404 });
    try {
      this.starting ??= this.ready().finally(() => { this.starting = undefined; });
      await this.starting;
      return await this.state.container!.getTcpPort(8080).fetch(new Request('http://container/synthesize', request));
    } catch { return new Response(null, { status: 503 }); }
  }
}
