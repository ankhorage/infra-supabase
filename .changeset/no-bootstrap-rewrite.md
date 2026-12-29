---
'@ankhorage/infra-supabase': patch
---

Stop writing provided Supabase bootstrap bundles back to the credential store. Without an operation
verifier, PostgREST reads the bundle's `jwtSecret`, so no derived verifier set has to be added.
Locally generated bundles and operation verifier preparation are unchanged.
