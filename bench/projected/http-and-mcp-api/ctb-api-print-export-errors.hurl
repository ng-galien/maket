# Généré par le banc. Ne pas modifier à la main.

# Print sans paramètre name
GET http://127.0.0.1:4465/print
HTTP 400
[Asserts]
header "Content-Type" contains "text/plain"
body == "Missing ?name= parameter"

# Print document inexistant
GET http://127.0.0.1:4465/print?name=ctb-api-inexistant
HTTP 400
[Asserts]
header "Content-Type" contains "text/plain"
body == "Document \"ctb-api-inexistant\" not found"

# Print cross-site refusé
GET http://127.0.0.1:4465/print?name=ctb-api-inexistant
Sec-Fetch-Site: cross-site
HTTP 403
[Asserts]
header "X-Content-Type-Options" == "nosniff"

# Miniature sans name
GET http://127.0.0.1:4465/api/thumb
HTTP 400
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" == "Missing ?name= parameter"

# Miniature document absent
GET http://127.0.0.1:4465/api/thumb?name=ctb-api-inexistant
HTTP 404
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" contains "not found"

# Export PDF sans name
GET http://127.0.0.1:4465/api/export-pdf
HTTP 400
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" == "Missing ?name= parameter"

# Export PDF document absent
GET http://127.0.0.1:4465/api/export-pdf?name=ctb-api-inexistant
HTTP 400
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" contains "not found"

# Export maket document absent
GET http://127.0.0.1:4465/api/export-maket?name=ctb-api-inexistant
HTTP 404
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" exists

# Import maket vide refusé
POST http://127.0.0.1:4465/api/import-maket
content-type: application/octet-stream
HTTP 400
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" == "Empty upload"

# Import maket invalide refusé
POST http://127.0.0.1:4465/api/import-maket
content-type: application/octet-stream
```
not-a-valid-bundle
```
HTTP 400
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.error" exists
