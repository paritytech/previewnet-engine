---
"@parity/ppn": patch
---

`ppn start westend --fork`, and `ppn fork fetch-bundle` with `PPN_NETWORK=westend`, now download a nightly westend bundle from the `bites` pre-release. `ppn start --fork --upgrade` without `--fresh-bite` now fails before it downloads anything
