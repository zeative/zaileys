---
'zaileys': patch
---

`reconnect.stallThreshold` now rejects a fractional value with `INVALID_OPTIONS`; before, one such as `2.5` made every retry past the threshold fire with no delay.
