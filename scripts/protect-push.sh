#!/bin/sh
# Run as a Git pre-push hook from the root of this checkout.
exec node scripts/check-source-tree.mjs --pre-push
