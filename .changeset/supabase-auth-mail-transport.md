---
'@ankhorage/infra-supabase': minor
---

Add an explicit `mail` adapter option for Supabase Auth verification: local inspectable mail capture and secret-backed SMTP projected into GoTrue. `requireVerification` now requires a transport; `autoSignIn` is unaffected.
