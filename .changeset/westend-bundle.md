---
"@parity/ppn": minor
---

`ppn start westend --fork` and `ppn fork fetch-bundle` download the nightly westend bundle from the `bites` pre-release instead of biting Westend. `ppn start --fork --upgrade` without `--fresh-bite` now fails before it downloads anything
