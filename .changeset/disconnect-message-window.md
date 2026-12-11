---
'zaileys': patch
---

mask at most 800 characters of a disconnect error message, so a huge server message can no longer stall the event loop for seconds before `disconnect.detail.message` is built
