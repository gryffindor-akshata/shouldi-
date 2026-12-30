# Should I?

Someone can't decide. You nudge their creature to an answer, the crowd pulls it to where the vote landed, and later the writer comes back to say what they did. No account.

One Cloudflare Worker serves the page, the API and link previews. Data lives in a D1 database.

## What's here

- `src/page.html`: the whole front end (design, game layer, calls to the API)
- `src/worker.js`: the server (posts, votes, replies, outcomes, reports, limits, link previews)
- `src/admin.html`: the moderation page at `/admin`
- `schema.sql`: the database tables
- `dist/worker.js`: the built single file that gets deployed (`node build.mjs` rebuilds it)

## Deploy

**From GitHub (what this repo is set up for).** In Cloudflare: Workers & Pages > Create > Import a repository, pick this repo, Deploy. Every push to `main` redeploys. The database is created on the first deploy and its tables on the first visit.

**From a computer.**

```
npm install
npx wrangler login
npx wrangler deploy
```

**After the first deploy,** add two secrets under the Worker's Settings > Variables and Secrets (or `npx wrangler secret put NAME`):

- `ADMIN_KEY`: the password for `/admin`. Make it long.
- `SALT`: any random string. It scrambles network addresses before they're stored.

## Run locally

```
npm install
npm run dev
```

## Rules the server enforces

- One vote per person per dilemma. The split is only sent after you vote.
- At most 8 votes on one dilemma from one network per day, 5 posts an hour, 30 replies an hour.
- No links, handles, emails or phone numbers in posts or replies.
- Posts that read like a crisis are not published; the poster is pointed to findahelpline.com.
- Page views never write to the database; the feed and the verdict counter are cached in memory for 30 to 60 seconds.
- A poster can move a post to another phone with a private one-time link.
- One-liners hide after 2 reports from different networks; `/admin` can restore them.
- Every letter gets a made-up name and a creature chosen from its topic. The writer can swap the creature, and can mark a letter serious for a calmer version.
- A post hides itself after 5 reports from different networks. `/admin` can take down, restore, or mark a post as "keep".

## Changing things

- Limits and the report threshold: top of `src/worker.js`.
- Colours and fonts: the `:root` block at the top of `src/page.html`.
- Link preview image: `src/og.png` (1200x630).

Run `node build.mjs` after any change, then deploy again.
