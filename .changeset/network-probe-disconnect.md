---
'zaileys': patch
---

`disconnect()` now aborts a reconnect's DNS network check, so its 5-second timeout no longer outlives the client and keeps the process alive. `probeNetwork()` takes an optional `AbortSignal` as its third argument.
