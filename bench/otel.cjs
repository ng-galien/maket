"use strict";

const http = require("node:http");
const crypto = require("node:crypto");

const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
const serviceName = process.env.OTEL_SERVICE_NAME || "maket";

if (endpoint) {
  const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i;
  const wallOffsetNs = BigInt(Date.now()) * 1_000_000n - process.hrtime.bigint();
  const nowUnixNs = () => (wallOffsetNs + process.hrtime.bigint()).toString();
  const originalEmit = http.Server.prototype.emit;

  http.Server.prototype.emit = function patchedEmit(event, req, res) {
    if (event !== "request" || !req || !res) {
      return originalEmit.apply(this, arguments);
    }
    const header = req.headers && req.headers.traceparent;
    const match = typeof header === "string" ? TRACEPARENT_RE.exec(header.trim()) : null;
    if (!match) {
      return originalEmit.apply(this, arguments);
    }

    const traceId = match[1].toLowerCase();
    const parentSpanId = match[2].toLowerCase();
    const spanId = crypto.randomBytes(8).toString("hex");
    const startNs = nowUnixNs();
    const method = req.method || "GET";
    let urlPath = "/";
    try {
      urlPath = new URL(req.url || "/", "http://127.0.0.1").pathname;
    } catch {}

    let sent = false;
    const emitSpan = () => {
      if (sent) return;
      sent = true;
      const statusCode = Number(res.statusCode) || 0;
      const payload = {
        resourceSpans: [
          {
            resource: {
              attributes: [{ key: "service.name", value: { stringValue: serviceName } }],
            },
            scopeSpans: [
              {
                scope: { name: "maket-bench-otel", version: "1.0.0" },
                spans: [
                  {
                    traceId,
                    spanId,
                    parentSpanId,
                    name: `${method} ${urlPath}`,
                    kind: 2,
                    startTimeUnixNano: startNs,
                    endTimeUnixNano: nowUnixNs(),
                    status: { code: statusCode >= 500 ? 2 : 1 },
                    attributes: [
                      {
                        key: "http.request.method",
                        value: { stringValue: method },
                      },
                      { key: "url.path", value: { stringValue: urlPath } },
                      {
                        key: "http.response.status_code",
                        value: { intValue: String(statusCode) },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      try {
        fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(1000),
        }).catch(() => {});
      } catch {}
    };

    res.once("finish", emitSpan);
    res.once("close", emitSpan);
    return originalEmit.apply(this, arguments);
  };
}
