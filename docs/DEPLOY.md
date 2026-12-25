# Putting Tindahan POS online

You need your own accounts at four services. Nobody has run these steps against the real services yet,
so do it once with test keys and a pretend shop before a real one depends on it.

| Service | What for |
|---|---|
| [Turso](https://turso.tech) | The databases: one for the platform, one per shop |
| [Supabase](https://supabase.com) | Owners sign in with a code sent by email |
| [PayMongo](https://www.paymongo.com) | Owners pay for their plan |
| [Render](https://render.com) | Runs the API and serves the app |

Keep every key in the services' own settings pages. Never put one in this repository.

## 1. Turso

With the Turso CLI, signed in:

```powershell
turso group create tenants
```

```powershell
turso db create pos-control --group tenants
```

Then note these for step 4:

- `turso db show pos-control --url` → `CONTROL_DB_URL`
- `turso group tokens create tenants` → `TURSO_DB_AUTH_TOKEN` and `CONTROL_DB_AUTH_TOKEN`
- `turso auth api-tokens mint pos-api` → `TURSO_API_TOKEN`
- your organization's name → `TURSO_ORG`

## 2. Supabase

Create a project, turn on **Email** under Authentication → Providers, and put `{{ .Token }}` in the
"Magic Link" email template so the email shows the 6-digit code. Supabase's built-in email is only for
trying things out, so connect your own SMTP service there before real owners sign up.

- `AUTH_JWKS_URL` = `https://<project>.supabase.co/auth/v1/.well-known/jwks.json`
- `AUTH_ISSUER` = `https://<project>.supabase.co/auth/v1`
- `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are under Project Settings → API

## 3. PayMongo

Stay in **Test mode**. Copy the test secret key into `PAYMONGO_SECRET_KEY`. The webhook comes after
step 4, because it needs the API's address. The list of events is in the README.

## 4. Render

New → Blueprint → this repository. It reads `render.yaml` and asks for the values above. Two of them
are the addresses Render gives the services:

- `APP_URL`: the app's address, e.g. `https://tindahan-pos.onrender.com`
- `API_PUBLIC_URL` and `VITE_API_URL`: the API's address

If they aren't known yet, type a guess, then correct them and redeploy both services. Leave `SMTP_URL`
and `EMAIL_FROM` empty to go without reminder emails.

Add the webhook `https://<api address>/webhooks/paymongo` in PayMongo, put its signing secret in
`PAYMONGO_WEBHOOK_SECRET`, and redeploy the API.

## 5. Check it before anyone relies on it

1. `https://<api address>/health` answers `"ok": true`.
2. Sign up a pretend shop, sell something, and see it in Orders.
3. Turn off the internet on the device. Sell again, close the app, and open it. Turn the internet back
   on: the sale gets a number.
4. Pay for a plan with a PayMongo test card and see it under Manage → Plan.
5. Print a receipt on the printer you will use.

Make yourself the super-admin after signing in once, from the API service's Shell on Render:

```powershell
npm run admin:grant -- you@example.com
```

Only then switch PayMongo to live keys.

## Updating later

Push to `main`. The API updates every shop's database as it starts, and the log lists any that failed.
Shops still on the previous version keep selling in the meantime. Back up first: Turso can bring a
database back to an earlier moment, within the time your Turso plan allows.
