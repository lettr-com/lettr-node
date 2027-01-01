---
"lettr": minor
---

Added: `region` on the auth check response. `authCheck()` now returns the data region of the key's team (`"eu"` or `"us"`), typed as the new `DataRegion`. The field is optional, so a response without it still parses.
