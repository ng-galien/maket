# Généré par le banc. Ne pas modifier à la main.

# Lire le shell HTML
GET http://127.0.0.1:4465/
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Referrer-Policy" == "strict-origin-when-cross-origin"
header "X-Frame-Options" == "SAMEORIGIN"
header "Permissions-Policy" == "camera=(), microphone=(), geolocation=()"
header "Content-Security-Policy" contains "object-src 'none'; base-uri 'self'; form-action 'self'"
header "Cache-Control" == "no-cache"
header "Content-Type" contains "text/html"
body contains "<!doctype html>"
body contains "text-scale"
body contains "color-scheme"

# Lire le lien document
GET http://127.0.0.1:4465/documents/ctb-api-missing-id/read
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Cache-Control" == "no-cache"
header "Content-Type" contains "text/html"
body contains "<base href=\"/\" />"
body contains "maket-base-path"

# Lire le manifest PWA
GET http://127.0.0.1:4465/manifest.webmanifest
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Cache-Control" == "no-cache"
header "Content-Type" contains "manifest+json"
jsonpath "$.name" == "Maket"
jsonpath "$.icons" isCollection
jsonpath "$.id" == "/"
jsonpath "$.short_name" == "Maket"
jsonpath "$.description" == "Visual design workspace for AI assistants"
jsonpath "$.start_url" == "/"
jsonpath "$.scope" == "/"
jsonpath "$.display" == "standalone"
jsonpath "$.background_color" == "#111111"
jsonpath "$.theme_color" == "#111111"

# Lire le service worker
GET http://127.0.0.1:4465/service-worker.js
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Cache-Control" == "no-cache"
header "Content-Type" contains "javascript"
body contains "fetch"

# Lire auto-page-size.js
GET http://127.0.0.1:4465/auto-page-size.js
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "javascript"
body contains "maketAutoPagesReady"

# Lire print-autostart.js
GET http://127.0.0.1:4465/print-autostart.js
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "javascript"
body contains "window.print()"
