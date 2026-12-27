# Shamrock Scramble

A cooperative word game for 3 to 6 people. Join with a room code, no accounts.

- **Supabase** holds the rooms (Postgres), runs the rules (Edge Function `play`) and tells browsers when something changed (Realtime).
- **`web/`** is a plain static site. Supabase can't serve web pages, so host it on Vercel, Netlify or Cloudflare Pages.

## How it's hosted

- **Site:** Vercel publishes `web/` whenever `main` changes. `vercel.json` has the settings.
- **Server:** the `play` function and the two `crosspatch_` tables live in Supabase. Pushing here does **not** update them. After changing anything in `supabase/functions/play/`, redeploy it:

  ```bash
  npx supabase functions deploy play --project-ref YOUR_PROJECT_REF
  ```
- `web/config.js` holds the Supabase URL and publishable key. Both are safe to publish. Never put a secret key there.

To use a new Supabase project, run `supabase/migrations/` there, deploy the function, and update `web/config.js`.

## Try it on your own computer

`npm run dev`, then open http://localhost:3000 in three tabs. This needs Node 20+ and no Supabase project. Rooms live in memory.

`npm test` checks the rules and the server.

## Change things

- Cards and words: `supabase/functions/play/cards.js` (then redeploy the function)
- Rules and scoring: `supabase/functions/play/game.js`
- Look: `web/style.css`

Rooms untouched for 24 hours are deleted when someone starts a new one.
