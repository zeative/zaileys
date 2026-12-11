---
'zaileys': patch
---

a sent sound sticker now keeps its sound in the message store, so a retry resend or a forward of the stored copy still plays it; the sound rides on the native `audioMessage` field instead of a global encoder patch.
