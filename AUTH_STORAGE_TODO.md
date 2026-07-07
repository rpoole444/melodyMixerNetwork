# Auth Storage Hardening TODO

Human Frequency currently keeps the Rails JWT in the legacy browser key:

```text
melody_mixer_auth_token
```

That preserves the existing login behavior, but the production target should be a secure HTTP-only cookie/session flow.

Next steps:

1. Add secure, same-site Rails cookies for production API sessions.
2. Confirm frontend and backend production domains support credentialed requests.
3. Move token/session issuance out of frontend-readable storage.
4. Keep logout clearing the legacy key during migration.
5. Remove direct `localStorage` auth token access once cookie auth is live.

Do not store API keys, AzuraCast secrets, AWS credentials, or signed S3 URLs in browser storage.
