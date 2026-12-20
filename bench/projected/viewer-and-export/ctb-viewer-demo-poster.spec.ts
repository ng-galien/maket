// Généré par le banc. Ne pas modifier à la main.

import { test } from '@playwright/test';
import { browserOptions, browserProjection } from '../_browser.ts';

test.use(browserOptions);

test("ctb-viewer-demo-poster", async ({ page, browser }) => {
  test.setTimeout(60000);
  const runner = await browserProjection(page, browser, {"variables":{},"rules":[{"name":"uuid","pattern":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}","measures":["aria","text","network","url","body"]},{"name":"iso-timestamp","pattern":"\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z?","measures":["aria","text","network","url","body"]},{"name":"thumb-timestamp","pattern":"(?<=[?&]t=)\\d{10,13}","measures":["network","url"]},{"name":"asset-hash","pattern":"(?<=/assets/)[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}(?=\\.(?:js|css|mjs))","measures":["network","url","body"]},{"name":"document-id","pattern":"(?<=/documents/)[A-Za-z0-9_-]{12,36}(?=/read\\b)","measures":["network","url","body"]},{"name":"google-font-url","pattern":"(?:/s/(?:raleway|jetbrainsmono|dmmono|manrope|fraunces)/\\S+|/l/font\\?kit=\\S+)","measures":["network"]}]});
  await runner.step(1, () => page.goto("http://127.0.0.1:4465" + runner.value("/demo.html")),
    {
      "url": "http://127.0.0.1:4465/demo.html",
      "aria": [
        "- text: Maket Space + glisser pour se déplacer · Molette pour zoomer",
        "- button \"Labels + collection\"",
        "- button \"Poster\"",
        "- button \"Wireframe\"",
        "- button \"Menu\"",
        "- button \"Social series\"",
        "- button \"Living document\"",
        "- text: Toi Session rejouée · étape 1/9 “Create price labels for my farm shop — here's my product list.” Démo Maket",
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
        "Session rejouée · étape 1/9",
        "“Create price labels for my farm shop — here's my product list.”",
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
        "GET /demo.html → 200",
        "GET ⟨google-font-url⟩ → 200"
      ]
    });
  await runner.step(2, () => page.getByRole("button", { name: runner.value("Poster"), exact: true }).click(),
    {
      "url": "http://127.0.0.1:4465/demo.html",
      "aria": [
        "- text: Maket Space + glisser pour se déplacer · Molette pour zoomer",
        "- button \"Labels + collection\"",
        "- button \"Poster\"",
        "- button \"Wireframe\"",
        "- button \"Menu\"",
        "- button \"Social series\"",
        "- button \"Living document\"",
        "- text: Toi Session rejouée · étape 1/9 “I need a poster for our brass festival in March.” Démo Maket",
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
        "Session rejouée · étape 1/9",
        "“I need a poster for our brass festival in March.”",
        "Démo Maket",
        ".maket"
      ],
      "network": []
    });
  await runner.step(3, () => page.getByRole("button", { name: runner.value("Pause"), exact: true }).click(),
    {
      "url": "http://127.0.0.1:4465/demo.html",
      "aria": [
        "- text: Maket Space + glisser pour se déplacer · Molette pour zoomer",
        "- button \"Labels + collection\"",
        "- button \"Poster\"",
        "- button \"Wireframe\"",
        "- button \"Menu\"",
        "- button \"Social series\"",
        "- button \"Living document\"",
        "- text: Toi Session rejouée · étape 1/9 “I need a poster for our brass festival in March.” Démo Maket",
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
        "Session rejouée · étape 1/9",
        "“I need a poster for our brass festival in March.”",
        "Démo Maket",
        ".maket"
      ],
      "network": []
    });
  await runner.step(4, () => page.getByLabel(runner.value("Chronologie"), { exact: true }).fill(runner.value("6")),
    {
      "url": "http://127.0.0.1:4465/demo.html",
      "aria": [
        "- text: Maket Space + glisser pour se déplacer · Molette pour zoomer LES DOCKS · SEASON 12",
        "- heading \"MIDNIGHT BRASS FESTIVAL\" [level=1]",
        "- text: Fri 13 – Sun 15 March · 8pm 20:30 The Copper Section 21:45 Nora Vane Quartet 23:00 Balkan Tide 00:15 Saint-Louis Brass Band 01:30 Late set · DJ Mille-Feuille poster / event-poster",
        "- button \"Fermer\"",
        "- text: event-poster A4 · 210×297mm · 1 page",
        "- button \"Labels + collection\"",
        "- button \"Poster\"",
        "- button \"Wireframe\"",
        "- button \"Menu\"",
        "- button \"Social series\"",
        "- button \"Living document\"",
        "- text: \"Ton agent Session rejouée · étape 7/9 Revision: stacked 74px display type. Démo Maket\"",
        "- button \"Étape précédente\"",
        "- button \"Lire\"",
        "- button \"Étape suivante\"",
        "- slider \"Chronologie\": \"6\"",
        "- button \".maket\""
      ],
      "text": [
        "MAKET",
        "Space + glisser pour se déplacer · Molette pour zoomer",
        "LES DOCKS · SEASON 12",
        "MIDNIGHT",
        "BRASS",
        "FESTIVAL",
        "Fri 13 – Sun 15 March · 8pm",
        "20:30",
        "The Copper Section",
        "21:45",
        "Nora Vane Quartet",
        "23:00",
        "Balkan Tide",
        "00:15",
        "Saint-Louis Brass Band",
        "01:30",
        "Late set · DJ Mille-Feuille",
        "poster / event-poster",
        "event-poster",
        "A4 · 210×297mm · 1 page",
        "Labels + collection",
        "Poster",
        "Wireframe",
        "Menu",
        "Social series",
        "Living document",
        "TON AGENT",
        "Session rejouée · étape 7/9",
        "Revision: stacked 74px display type.",
        "Démo Maket",
        ".maket"
      ],
      "network": [
        "GET /css2?family=DM+Mono:wght@400;500&family=Manrope:wght@400;500;600;700&family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&display=swap → 200",
        "GET ⟨google-font-url⟩ → 200",
        "GET ⟨google-font-url⟩ → 200",
        "GET ⟨google-font-url⟩ → 200",
        "GET ⟨google-font-url⟩ → 200"
      ]
    });
});
