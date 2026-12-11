---
'zaileys': patch
---

Saved disappearing timers are loaded once per client and never override a chat that was cleared while they loaded, so a chat whose timer was switched off no longer gets it back after a slow store read or a reconnect.
