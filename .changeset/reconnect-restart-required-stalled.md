---
'zaileys': patch
---

The first `restart-required` (515) reconnects at once again after the slow reconnect tiers began, so re-linking after a long outage no longer waits 5 to 30 minutes or fires `reconnect-stalled`.
