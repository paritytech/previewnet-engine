---
"@parity/ppn": minor
---

`ppn fetch` and `ppn bite` check every release asset they download against the committed `config/release.lock.json`, which the tarball, the Docker image and the npm package ship, and fail when upstream changed an asset since it was locked. `ppn fetch --if-needed`, which `make start` runs, now fetches again any file stamped at another pin. Every descriptor pins exact upstream tags; `"updates": "latest"` marks a pin the daily `Update pins` PR moves forward
