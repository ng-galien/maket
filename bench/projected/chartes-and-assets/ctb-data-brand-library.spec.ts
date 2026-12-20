// Généré par le banc. Ne pas modifier à la main.

import { test } from '@playwright/test';
import { browserOptions, browserProjection } from '../_browser.ts';

test.use(browserOptions);

test("ctb-data-brand-library", async ({ page, browser }) => {
  test.setTimeout(60000);
  const runner = await browserProjection(page, browser, {"variables":{},"rules":[{"name":"uuid","pattern":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}","measures":["aria","text","network","url","body"]},{"name":"iso-timestamp","pattern":"\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z?","measures":["aria","text","network","url","body"]},{"name":"thumb-timestamp","pattern":"(?<=[?&]t=)\\d{10,13}","measures":["network","url"]},{"name":"asset-hash","pattern":"(?<=/assets/)[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}(?=\\.(?:js|css|mjs))","measures":["network","url","body"]},{"name":"document-id","pattern":"(?<=/documents/)[A-Za-z0-9_-]{12,36}(?=/read\\b)","measures":["network","url","body"]},{"name":"google-font-url","pattern":"(?:/s/(?:raleway|jetbrainsmono|dmmono|manrope|fraunces)/\\S+|/l/font\\?kit=\\S+)","measures":["network"]}]});
  await runner.step(1, () => page.goto("http://127.0.0.1:4465" + runner.value("/")),
    {
      "url": "http://127.0.0.1:4465/",
      "aria": [
        "- banner:",
        "  - link \"Skip to main content\":",
        "    - /url: \"#main-content\"",
        "  - status \"Maket connected\"",
        "  - navigation \"Document location\":",
        "    - button \"Clear document category filters\"",
        "  - button \"Open document\"",
        "- complementary \"Documents\":",
        "  - navigation \"Maket libraries\":",
        "    - button \"Documents\" [expanded]",
        "    - button \"Workspaces\"",
        "    - button \"Photos\"",
        "    - button \"Collections\"",
        "    - button \"Brand\"",
        "    - button \"Exchanges\"",
        "  - button \"Help\"",
        "  - button \"Settings\"",
        "  - button \"Pin navigation\"",
        "  - 'combobox \"Search… @category #locked :rating\"'",
        "  - button \"New document\"",
        "  - button \"Import .maket\"",
        "  - button \"List view\"",
        "  - button \"Grid view\"",
        "  - text: No documents",
        "  - separator \"Resize library panel\"",
        "- main: Maket Space + drag to pan · Scroll to zoom"
      ],
      "text": [
        "Skip to main content",
        "/",
        "Open document",
        "No documents",
        "MAKET",
        "Space + drag to pan · Scroll to zoom"
      ],
      "network": [
        "GET / → 200",
        "GET /assets/⟨asset-hash⟩.css → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /assets/⟨asset-hash⟩.js → 200",
        "GET /css2?family=Raleway:wght@400;600;800&family=JetBrains+Mono:wght@400;600&display=swap → 200",
        "GET /favicon.svg?v=4 → 200",
        "GET ⟨google-font-url⟩ → 200"
      ]
    });
  await runner.step(2, () => page.getByRole("button", { name: runner.value("Brand"), exact: true }).click(),
    {
      "url": "http://127.0.0.1:4465/",
      "aria": [
        "- banner:",
        "  - link \"Skip to main content\":",
        "    - /url: \"#main-content\"",
        "  - status \"Maket connected\"",
        "  - navigation \"Document location\":",
        "    - button \"Clear document category filters\"",
        "  - button \"Open document\"",
        "- complementary \"Brand\":",
        "  - navigation \"Maket libraries\":",
        "    - button \"Documents\"",
        "    - button \"Workspaces\"",
        "    - button \"Photos\"",
        "    - button \"Collections\"",
        "    - button \"Brand\" [expanded]",
        "    - button \"Exchanges\"",
        "  - button \"Help\"",
        "  - button \"Settings\"",
        "  - button \"Pin navigation\"",
        "  - textbox \"Search brand guides…\"",
        "  - button \"List view\"",
        "  - button \"Grid view\"",
        "  - text: No brand guides Ask your agent to generate one from your visual identity.",
        "  - separator \"Resize library panel\"",
        "- main: Maket Space + drag to pan · Scroll to zoom"
      ],
      "text": [
        "Skip to main content",
        "/",
        "Open document",
        "No brand guides",
        "Ask your agent to generate one from your visual identity.",
        "MAKET",
        "Space + drag to pan · Scroll to zoom"
      ],
      "network": [
        "GET /api/chartes → 200"
      ]
    });
  await runner.step(3, () => page.getByRole("button", { name: runner.value("Grid view"), exact: true }).click(),
    {
      "url": "http://127.0.0.1:4465/",
      "aria": [
        "- banner:",
        "  - link \"Skip to main content\":",
        "    - /url: \"#main-content\"",
        "  - status \"Maket connected\"",
        "  - navigation \"Document location\":",
        "    - button \"Clear document category filters\"",
        "  - button \"Open document\"",
        "- complementary \"Brand\":",
        "  - navigation \"Maket libraries\":",
        "    - button \"Documents\"",
        "    - button \"Workspaces\"",
        "    - button \"Photos\"",
        "    - button \"Collections\"",
        "    - button \"Brand\" [expanded]",
        "    - button \"Exchanges\"",
        "  - button \"Help\"",
        "  - button \"Settings\"",
        "  - button \"Pin navigation\"",
        "  - textbox \"Search brand guides…\"",
        "  - button \"List view\"",
        "  - button \"Grid view\"",
        "  - text: No brand guides Ask your agent to generate one from your visual identity.",
        "  - separator \"Resize library panel\"",
        "- main: Maket Space + drag to pan · Scroll to zoom"
      ],
      "text": [
        "Skip to main content",
        "/",
        "Open document",
        "No brand guides",
        "Ask your agent to generate one from your visual identity.",
        "MAKET",
        "Space + drag to pan · Scroll to zoom"
      ],
      "network": []
    });
  await runner.step(4, () => page.getByLabel(runner.value("Search brand guides…"), { exact: true }).fill(runner.value("ctb-data-missing")),
    {
      "url": "http://127.0.0.1:4465/",
      "aria": [
        "- banner:",
        "  - link \"Skip to main content\":",
        "    - /url: \"#main-content\"",
        "  - status \"Maket connected\"",
        "  - navigation \"Document location\":",
        "    - button \"Clear document category filters\"",
        "  - button \"Open document\"",
        "- complementary \"Brand\":",
        "  - navigation \"Maket libraries\":",
        "    - button \"Documents\"",
        "    - button \"Workspaces\"",
        "    - button \"Photos\"",
        "    - button \"Collections\"",
        "    - button \"Brand\" [expanded]",
        "    - button \"Exchanges\"",
        "  - button \"Help\"",
        "  - button \"Settings\"",
        "  - button \"Pin navigation\"",
        "  - textbox \"Search brand guides…\": ctb-data-missing",
        "  - button \"Clear search\"",
        "  - button \"List view\"",
        "  - button \"Grid view\"",
        "  - text: No brand guides Ask your agent to generate one from your visual identity.",
        "  - separator \"Resize library panel\"",
        "- main: Maket Space + drag to pan · Scroll to zoom"
      ],
      "text": [
        "Skip to main content",
        "/",
        "Open document",
        "No brand guides",
        "Ask your agent to generate one from your visual identity.",
        "MAKET",
        "Space + drag to pan · Scroll to zoom"
      ],
      "network": []
    });
  await runner.step(5, () => page.getByRole("button", { name: runner.value("Clear search"), exact: true }).click(),
    {
      "url": "http://127.0.0.1:4465/",
      "aria": [
        "- banner:",
        "  - link \"Skip to main content\":",
        "    - /url: \"#main-content\"",
        "  - status \"Maket connected\"",
        "  - navigation \"Document location\":",
        "    - button \"Clear document category filters\"",
        "  - button \"Open document\"",
        "- complementary \"Brand\":",
        "  - navigation \"Maket libraries\":",
        "    - button \"Documents\"",
        "    - button \"Workspaces\"",
        "    - button \"Photos\"",
        "    - button \"Collections\"",
        "    - button \"Brand\" [expanded]",
        "    - button \"Exchanges\"",
        "  - button \"Help\"",
        "  - button \"Settings\"",
        "  - button \"Pin navigation\"",
        "  - textbox \"Search brand guides…\"",
        "  - button \"List view\"",
        "  - button \"Grid view\"",
        "  - text: No brand guides Ask your agent to generate one from your visual identity.",
        "  - separator \"Resize library panel\"",
        "- main: Maket Space + drag to pan · Scroll to zoom"
      ],
      "text": [
        "Skip to main content",
        "/",
        "Open document",
        "No brand guides",
        "Ask your agent to generate one from your visual identity.",
        "MAKET",
        "Space + drag to pan · Scroll to zoom"
      ],
      "network": []
    });
  await runner.step(6, () => page.getByRole("button", { name: runner.value("List view"), exact: true }).click(),
    {
      "url": "http://127.0.0.1:4465/",
      "aria": [
        "- banner:",
        "  - link \"Skip to main content\":",
        "    - /url: \"#main-content\"",
        "  - status \"Maket connected\"",
        "  - navigation \"Document location\":",
        "    - button \"Clear document category filters\"",
        "  - button \"Open document\"",
        "- complementary \"Brand\":",
        "  - navigation \"Maket libraries\":",
        "    - button \"Documents\"",
        "    - button \"Workspaces\"",
        "    - button \"Photos\"",
        "    - button \"Collections\"",
        "    - button \"Brand\" [expanded]",
        "    - button \"Exchanges\"",
        "  - button \"Help\"",
        "  - button \"Settings\"",
        "  - button \"Pin navigation\"",
        "  - textbox \"Search brand guides…\"",
        "  - button \"List view\"",
        "  - button \"Grid view\"",
        "  - text: No brand guides Ask your agent to generate one from your visual identity.",
        "  - separator \"Resize library panel\"",
        "- main: Maket Space + drag to pan · Scroll to zoom"
      ],
      "text": [
        "Skip to main content",
        "/",
        "Open document",
        "No brand guides",
        "Ask your agent to generate one from your visual identity.",
        "MAKET",
        "Space + drag to pan · Scroll to zoom"
      ],
      "network": []
    });
});
