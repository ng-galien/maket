# Généré par le banc. Ne pas modifier à la main.

# Lister les chartes
GET http://127.0.0.1:4465/api/chartes
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "application/json"
body startsWith "["

# Chercher une charte absente
GET http://127.0.0.1:4465/api/charte/ctb-api-inexistante
HTTP 404
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "application/json"
jsonpath "$.error" == "Charte not found"

# Créer une charte via MCP
POST http://127.0.0.1:4465/mcp
Accept: application/json, text/event-stream
content-type: application/json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "maket_charte",
    "arguments": {
      "action": "set",
      "name": "{{charte}}",
      "description": "Charte API CTB",
      "tokens": {
        "color": {
          "primary": "#2563EB"
        }
      }
    }
  }
}
HTTP 200
[Asserts]
header "Content-Type" contains "text/event-stream"
body contains "{{charte}}"

# Lire la charte créée
GET http://127.0.0.1:4465/api/charte/{{charte}}
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "application/json"
jsonpath "$.name" == "{{charte}}"
jsonpath "$.description" == "Charte API CTB"
jsonpath "$.tokens.color.primary" == "#2563EB"

# Supprimer la charte créée
POST http://127.0.0.1:4465/mcp
Accept: application/json, text/event-stream
content-type: application/json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "maket_charte",
    "arguments": {
      "action": "delete",
      "name": "{{charte}}"
    }
  }
}
HTTP 200
[Asserts]
header "Content-Type" contains "text/event-stream"
body contains "deleted"
