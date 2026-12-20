# Généré par le banc. Ne pas modifier à la main.

# Lister les images
GET http://127.0.0.1:4465/api/assets
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "application/json"
jsonpath "$.images" isCollection

# Refuser extension interdite
POST http://127.0.0.1:4465/api/upload
content-type: application/json
{
  "filename": "{{asset}}.txt",
  "data": "eA=="
}
HTTP 400
[Asserts]
jsonpath "$.error" contains "not allowed"

# Refuser JSON invalide
POST http://127.0.0.1:4465/api/upload
content-type: application/json
```
{bad json
```
HTTP 400
[Asserts]
jsonpath "$.error" == "Invalid JSON"

# Refuser SVG actif XSS
POST http://127.0.0.1:4465/api/upload
content-type: application/json
{
  "filename": "{{asset}}-xss.svg",
  "data": "PHN2Zy9vbmxvYWQ9YWxlcnQoMSk+PC9zdmc+"
}
HTTP 400
[Asserts]
jsonpath "$.error" exists

# Envoyer un SVG sain
POST http://127.0.0.1:4465/api/upload
content-type: application/json
{
  "filename": "{{asset}}.svg",
  "data": "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NCIgaGVpZ2h0PSI2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiBmaWxsPSIjMjU2M2ViIi8+PC9zdmc+"
}
HTTP 200
[Asserts]
jsonpath "$.ok" == true
jsonpath "$.file" == "{{asset}}.svg"

# Lire le SVG avec sandbox CSP
GET http://127.0.0.1:4465/assets/{{asset}}.svg
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Security-Policy" == "default-src 'none'; style-src 'unsafe-inline'; sandbox"
header "Content-Type" contains "image/svg+xml"
body contains "<svg"

# Lire la miniature du SVG
HEAD http://127.0.0.1:4465/assets/thumb/{{asset}}.svg
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "image/png"

# Lire la prévisualisation SVG
HEAD http://127.0.0.1:4465/assets/preview/{{asset}}.svg
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "image/png"

# Vérifier présence dans liste
GET http://127.0.0.1:4465/api/assets
HTTP 200
[Asserts]
body contains "{{asset}}.svg"

# Refuser SVG actif absent
GET http://127.0.0.1:4465/assets/{{asset}}-xss.svg
HTTP 404

# Supprimer le SVG créé
POST http://127.0.0.1:4465/mcp
Accept: application/json, text/event-stream
content-type: application/json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "maket_image",
    "arguments": {
      "action": "delete",
      "filename": "{{asset}}.svg"
    }
  }
}
HTTP 200
[Asserts]
header "Content-Type" contains "text/event-stream"
body contains "{{asset}}.svg"
