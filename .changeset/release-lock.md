---
"@parity/ppn": minor
---

`ppn fetch` checks every release asset it downloads against `config/release.lock.json`, which each release now ships inside the tarball, the Docker image and the npm package, and fails when upstream changed an asset after the release. Every descriptor pins exact upstream tags; `"updates": "latest"` marks a pin the daily `Update pins` PR moves forward
