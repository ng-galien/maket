// Bench seed: once the server answers, the bench library holds its reference document.
// Maket refuses to delete the last document, so a journey that creates then deletes its own document needs another one.

const port = process.env.MAKET_PORT;
const seed = "Bench reference";

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  return response.text();
}

async function plant(): Promise<void> {
  const found = await call("maket_doc", { action: "lookup", doc: seed });
  if (!found.includes('"isError":true')) return;
  await call("maket_doc", { action: "new", doc: seed, format: "A5" });
  await call("maket_html", {
    action: "set",
    doc: seed,
    page: 1,
    html: '<section data-id="s1"><h1 data-id="t1">Bench reference</h1></section>',
  });
}

async function waitAndPlant(attempt: number): Promise<void> {
  try {
    const health = await fetch(`http://127.0.0.1:${port}/api/chartes`);
    if (health.ok) return plant();
  } catch {
    // server not listening yet
  }
  if (attempt < 120) {
    setTimeout(() => void waitAndPlant(attempt + 1), 500).unref();
  }
}

if (port) setTimeout(() => void waitAndPlant(0), 500).unref();
