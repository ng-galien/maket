// Généré par le banc. Ne pas modifier à la main.

import { test } from '@playwright/test';
import { browserOptions, browserProjection } from '../_browser.ts';

test.use(browserOptions);

test("ctb-viewer-demo-social", async ({ page, browser }) => {
  test.setTimeout(60000);
  const runner = await browserProjection(page, browser, {"variables":{},"rules":[{"name":"uuid","pattern":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}","measures":["aria","text","network","url","body"]},{"name":"iso-timestamp","pattern":"\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z?","measures":["aria","text","network","url","body"]},{"name":"thumb-timestamp","pattern":"(?<=[?&]t=)\\d{10,13}","measures":["network","url"]},{"name":"asset-hash","pattern":"(?<=/assets/)[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}(?=\\.(?:js|css|mjs))","measures":["network","url","body"]},{"name":"document-id","pattern":"(?<=/documents/)[A-Za-z0-9_-]{12,36}(?=/read\\b)","measures":["network","url","body"]},{"name":"google-font-url","pattern":"(?:/s/(?:raleway|jetbrainsmono|dmmono|manrope|fraunces)/\\S+|/l/font\\?kit=\\S+)","measures":["network"]}]});
  await runner.step(1, () => page.goto("http://127.0.0.1:4465" + runner.value("/demo.html?scenario=social-series")),
    {
      "url": "http://127.0.0.1:4465/demo.html?scenario=social-series",
      "aria": [
        "- text: Maket Space + glisser pour se déplacer · Molette pour zoomer",
        "- button \"Labels + collection\"",
        "- button \"Poster\"",
        "- button \"Wireframe\"",
        "- button \"Menu\"",
        "- button \"Social series\"",
        "- button \"Living document\"",
        "- text: Toi Session rejouée · étape 1/8 “One announcement post per act — same look, square format.” Démo Maket",
        "- button \"Étape précédente\" [disabled]",
        "- button \"Pause\"",
        "- button \"Étape suivante\"",
        "- slider \"Chronologie\": \"0\"",
        "- button \".maket\""
      ],
      "text": [
        "MAKET",
        "Space + glisser pour se déplacer · Molette pour zoomer",
        "Labels + collection",
        "Poster",
        "Wireframe",
        "Menu",
        "Social series",
        "Living document",
        "TOI",
        "Session rejouée · étape 1/8",
        "“One announcement post per act — same look, square format.”",
        "Démo Maket",
        ".maket"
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
        "GET /demo.html?scenario=social-series → 200",
        "GET ⟨google-font-url⟩ → 200"
      ]
    });
  await runner.step(2, () => page.getByRole("button", { name: runner.value("Pause"), exact: true }).click(),
    {
      "url": "http://127.0.0.1:4465/demo.html?scenario=social-series",
      "aria": [
        "- text: Maket Space + glisser pour se déplacer · Molette pour zoomer",
        "- button \"Labels + collection\"",
        "- button \"Poster\"",
        "- button \"Wireframe\"",
        "- button \"Menu\"",
        "- button \"Social series\"",
        "- button \"Living document\"",
        "- text: Toi Session rejouée · étape 1/8 “One announcement post per act — same look, square format.” Démo Maket",
        "- button \"Étape précédente\" [disabled]",
        "- button \"Lire\"",
        "- button \"Étape suivante\"",
        "- slider \"Chronologie\": \"0\"",
        "- button \".maket\""
      ],
      "text": [
        "MAKET",
        "Space + glisser pour se déplacer · Molette pour zoomer",
        "Labels + collection",
        "Poster",
        "Wireframe",
        "Menu",
        "Social series",
        "Living document",
        "TOI",
        "Session rejouée · étape 1/8",
        "“One announcement post per act — same look, square format.”",
        "Démo Maket",
        ".maket"
      ],
      "network": []
    });
  await runner.step(3, () => page.getByLabel(runner.value("Chronologie"), { exact: true }).fill(runner.value("6")),
    {
      "url": "http://127.0.0.1:4465/demo.html?scenario=social-series",
      "aria": [
        "- text: Maket Space + glisser pour se déplacer · Molette pour zoomer MIDNIGHT BRASS The Copper Section Opening night Friday 13 · 20:30 LES DOCKS, NANTES Post - ligne 1 MIDNIGHT BRASS Nora Vane Quartet Modern jazz Friday 13 · 21:45 LES DOCKS, NANTES Post - ligne 2 MIDNIGHT BRASS Balkan Tide Brass fanfare Saturday 14 · 23:00 LES DOCKS, NANTES Post - ligne 3 MIDNIGHT BRASS DJ Mille-Feuille Late set Sunday 15 · 01:30 LES DOCKS, NANTES Post - ligne 4 launch-posts",
        "- button \"Fermer\"",
        "- text: launch-posts custom · 108×108mm · 1 page",
        "- button \"Labels + collection\"",
        "- button \"Poster\"",
        "- button \"Wireframe\"",
        "- button \"Menu\"",
        "- button \"Social series\"",
        "- button \"Living document\"",
        "- text: Ton agent Session rejouée · étape 7/8 Four acts, four ready-to-post cards — one template. Démo Maket",
        "- button \"Étape précédente\"",
        "- button \"Lire\"",
        "- button \"Étape suivante\"",
        "- slider \"Chronologie\": \"6\"",
        "- button \".maket\""
      ],
      "text": [
        "MAKET",
        "Space + glisser pour se déplacer · Molette pour zoomer",
        "MIDNIGHT BRASS",
        "The Copper Section",
        "Opening night",
        "Friday 13 · 20:30",
        "LES DOCKS, NANTES",
        "Post - ligne 1",
        "MIDNIGHT BRASS",
        "Nora Vane Quartet",
        "Modern jazz",
        "Friday 13 · 21:45",
        "LES DOCKS, NANTES",
        "Post - ligne 2",
        "MIDNIGHT BRASS",
        "Balkan Tide",
        "Brass fanfare",
        "Saturday 14 · 23:00",
        "LES DOCKS, NANTES",
        "Post - ligne 3",
        "MIDNIGHT BRASS",
        "DJ Mille-Feuille",
        "Late set",
        "Sunday 15 · 01:30",
        "LES DOCKS, NANTES",
        "Post - ligne 4",
        "launch-posts",
        "launch-posts",
        "custom · 108×108mm · 1 page",
        "Labels + collection",
        "Poster",
        "Wireframe",
        "Menu",
        "Social series",
        "Living document",
        "TON AGENT",
        "Session rejouée · étape 7/8",
        "Four acts, four ready-to-post cards — one template.",
        "Démo Maket",
        ".maket"
      ],
      "network": [
        "GET /css2?family=DM+Mono:wght@400;500&family=Manrope:wght@400;500;600;700&family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&display=swap → 200",
        "GET ⟨google-font-url⟩ → 200",
        "GET ⟨google-font-url⟩ → 200"
      ]
    });
});
