# Généré par le banc. Ne pas modifier à la main.

# OAuth sans paramètre code
GET http://127.0.0.1:4465/auth/google/callback
HTTP 400
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Cache-Control" == "no-store"
header "Referrer-Policy" == "no-referrer"
header "Content-Type" contains "text/plain"
body == "Missing authorization code"

# OAuth sans paramètre state
GET http://127.0.0.1:4465/auth/google/callback?code=ctb-api-code
HTTP 400
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Cache-Control" == "no-store"
header "Referrer-Policy" == "no-referrer"
header "Content-Type" contains "text/plain"
body == "Missing state parameter"

# Afficher le formulaire Gmail
GET http://127.0.0.1:4465/setup/gmail
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Cache-Control" == "no-store"
header "Referrer-Policy" == "no-referrer"
header "Content-Type" contains "text/html"
body contains "Connect Gmail"
body contains "name=\"credentials\""

# Refuser Gmail cross-site
GET http://127.0.0.1:4465/setup/gmail
Sec-Fetch-Site: cross-site
HTTP 403
[Asserts]
header "X-Content-Type-Options" == "nosniff"

# Refuser identifiants JSON invalide
POST http://127.0.0.1:4465/api/gmail/credentials
content-type: application/x-www-form-urlencoded
[Form]
credentials: { not json
HTTP 400
[Asserts]
header "Cache-Control" == "no-store"
header "Referrer-Policy" == "no-referrer"
header "Content-Type" contains "text/html"
body contains "parse as JSON"

# Refuser Referer externe Gmail
POST http://127.0.0.1:4465/api/gmail/credentials
Referer: https://evil.example/
content-type: application/x-www-form-urlencoded
[Form]
credentials: {"installed":{"client_id":"id","client_secret":"secret"}}
HTTP 403
[Asserts]
header "X-Content-Type-Options" == "nosniff"
