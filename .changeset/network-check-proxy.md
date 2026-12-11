---
'zaileys': patch
---

The reconnect DNS check is skipped when `baileys.agent` or `baileys.waWebSocketUrl` routes the socket through a proxy or another host, so a host that cannot resolve WhatsApp itself no longer stays offline forever after a network error.
