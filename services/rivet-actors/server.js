import { createServer } from "node:http";
import { registry } from "./actors.js";

registry.start();

const port = Number(process.env.PORT || 8080);
const publicServer = createServer((request, response) => {
  const pathname = new URL(request.url || "/", "http://localhost").pathname;
  if (request.method === "GET" && (pathname === "/" || pathname === "/health")) {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify({ ok: true, service: "atlas-rivet-counter" }));
    return;
  }
  response.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify({ ok: false, error: "not_found" }));
});
publicServer.listen(port, "0.0.0.0");

// Rivet collects runner metrics from this private loopback listener. Never
// expose the metrics endpoint on the public pool URL.
const metricsPort = Number(process.env.RIVETKIT_METRICS_PORT || 9464);
const metricsServer = createServer(async (request, response) => {
  if (request.method !== "GET" || new URL(request.url || "/", "http://localhost").pathname !== "/metrics") {
    response.writeHead(404);
    response.end();
    return;
  }
  try {
    const metrics = await registry.routes.prometheusMetrics();
    response.writeHead(metrics.status, Object.fromEntries(metrics.headers));
    response.end(await metrics.text());
  } catch {
    response.writeHead(503, { "cache-control": "no-store" });
    response.end("metrics unavailable\n");
  }
});
metricsServer.listen(metricsPort, "127.0.0.1");
