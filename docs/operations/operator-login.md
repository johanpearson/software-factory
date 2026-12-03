# Operator login

The API needs a password and a TOTP code before it serves anything except `/health` and the login route ([ADR 0003](../decisions/0003-local-only-hosting-for-mvp.md)). This page covers first-time setup, how a browser or script calls the API, and what the API does to protect the session.

## Set up

1. Run `pnpm --filter @factory/api auth:setup`.
2. Type a password of at least 16 characters. Nothing is echoed.
3. Copy the two `OPERATOR_*` lines it prints into `.env` (git-ignored).
4. Add the TOTP secret to an authenticator app, by key or with the `otpauth://` URI.
5. Start the API with `pnpm --filter @factory/api dev`. It refuses to start without both values.

To change the password or reset the authenticator, run the setup again and replace the lines. Existing sessions stay valid until they expire. To end them now, run `update operator_session set revoked_at = now()` as the owner role.

## Call the API

| Step | Request |
|---|---|
| Log in | `POST /auth/login` with `{ "password": "...", "totpCode": "123456" }`. The response sets the `factory_session` cookie and returns `csrfToken`. |
| Read | Send the cookie. |
| Change something | Send the cookie and the `x-csrf-token` header. Without the header the API answers 403 `csrf`. |
| Recover after a page reload | `GET /auth/session` returns the current `csrfToken`. |
| Log out | `POST /auth/logout`. |

## What protects the session

- **Default deny.** A route is protected unless its config says `public: true`. Unknown paths also answer 401.
- **Cookie.** `HttpOnly`, `SameSite=Strict`, `Path=/`. The database stores only a SHA-256 hash of the token.
- **Lifetime.** 12 hours from login, and 2 hours without use.
- **TOTP.** A code works once. The API accepts one 30-second step either side of the clock.
- **Lockout.** Five failed logins within 15 minutes lock login for the rest of that window, even for correct credentials (429 with `Retry-After`). The counter lives in memory, so a restart clears it.
- **Same answer for every failure.** A wrong password and a wrong code both return 401 `invalid_credentials`.
- **Audit.** Login, failed login and logout each write an `audit_event` in the same transaction as the change. Throttled attempts are logged but not audited, so an attacker cannot fill the append-only table.

Worker tokens (issue #10) are a second credential kind. They skip CSRF, because a bearer token is never attached by the browser on its own.
