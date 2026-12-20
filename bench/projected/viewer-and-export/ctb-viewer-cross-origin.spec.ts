// Généré par le banc. Ne pas modifier à la main.

import { test } from '@playwright/test';
import { browserOptions, browserProjection } from '../_browser.ts';

test.use(browserOptions);

test("ctb-viewer-cross-origin", async ({ page, browser }) => {
  test.setTimeout(60000);
  const runner = await browserProjection(page, browser, {"variables":{},"rules":[{"name":"uuid","pattern":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}","measures":["aria","text","network","url","body"]},{"name":"iso-timestamp","pattern":"\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z?","measures":["aria","text","network","url","body"]},{"name":"thumb-timestamp","pattern":"(?<=[?&]t=)\\d{10,13}","measures":["network","url"]},{"name":"asset-hash","pattern":"(?<=/assets/)[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}(?=\\.(?:js|css|mjs))","measures":["network","url","body"]},{"name":"document-id","pattern":"(?<=/documents/)[A-Za-z0-9_-]{12,36}(?=/read\\b)","measures":["network","url","body"]},{"name":"google-font-url","pattern":"(?:/s/(?:raleway|jetbrainsmono|dmmono|manrope|fraunces)/\\S+|/l/font\\?kit=\\S+)","measures":["network"]}]});
  await runner.step(1, () => page.goto("http://127.0.0.1:4465" + runner.value("/viewer.html?src=https://evil.example/bundle.maket")),
    {
      "url": "http://127.0.0.1:4465/viewer.html?src=https://evil.example/bundle.maket",
      "aria": [
        "- heading \"Visionneuse Maket\" [level=1]",
        "- text: Dépose un fichier",
        "- code: .maket",
        "- text: ici pour l’ouvrir Tout reste dans ton navigateur — rien n’est envoyé.",
        "- button \"Choisir un fichier\"",
        "- text: L’adresse du bundle doit avoir la même origine que la visionneuse"
      ],
      "text": [
        "Visionneuse Maket",
        "Dépose un fichier .maket ici pour l’ouvrir",
        "Tout reste dans ton navigateur — rien n’est envoyé.",
        "Choisir un fichier",
        "L’adresse du bundle doit avoir la même origine que la visionneuse"
      ],
      "network": [
        "GET /assets/⟨asset-hash⟩.css → 200",
        "GET /assets/⟨asset-hash⟩.css → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /css2?family=Raleway:wght@400;600;800&family=JetBrains+Mono:wght@400;600&display=swap → 200",
        "GET /viewer.html?src=https://evil.example/bundle.maket → 200",
        "GET ⟨google-font-url⟩ → 200"
      ]
    });
});
