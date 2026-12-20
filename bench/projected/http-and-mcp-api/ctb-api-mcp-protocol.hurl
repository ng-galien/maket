# Généré par le banc. Ne pas modifier à la main.

# Initialiser la session MCP
POST http://127.0.0.1:4465/mcp
Accept: application/json, text/event-stream
content-type: application/json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-11-25",
    "capabilities": {},
    "clientInfo": {
      "name": "ctb-api-mcp",
      "version": "1.0.0"
    }
  }
}
HTTP 200
[Asserts]
header "X-Content-Type-Options" == "nosniff"
header "Content-Type" contains "text/event-stream"
body contains "\"name\":\"maket\""
body contains "\"protocolVersion\":\"2025-11-25\""

# Refuser POST MCP non JSON
POST http://127.0.0.1:4465/mcp
content-type: text/plain
```
not json
```
HTTP 415
[Asserts]
jsonpath "$.error.code" == -32000

# Lister les outils MCP
POST http://127.0.0.1:4465/mcp
Accept: application/json, text/event-stream
content-type: application/json
{"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
HTTP 200
[Asserts]
header "Content-Type" contains "text/event-stream"
body contains "maket_doc"
body contains "maket_html"
body contains "maket_charte"

# Lister les documents vides
POST http://127.0.0.1:4465/mcp
Accept: application/json, text/event-stream
content-type: application/json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "maket_doc",
    "arguments": {
      "action": "list"
    }
  }
}
HTTP 200
[Asserts]
header "Content-Type" contains "text/event-stream"
body contains "No documents."
