---
"@parity/ppn": patch
---

The relay's light-client checkpoint in a network's Trinity stack descriptor is replaced only when the relay's GRANDPA authority set changes, so on the deployable profile the 6-hourly refresh and a restart that keeps the chains publish the same descriptor and `sequence`. The relay's light spec is published from the relay's third BABE epoch on, since smoldot rejects an earlier checkpoint
