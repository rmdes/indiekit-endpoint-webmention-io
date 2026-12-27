# CLAUDE.md

Guidance for working on `@rmdes/indiekit-endpoint-webmention-io`, a fork of `@indiekit/endpoint-webmention-io`. The README describes what it does for users.

## Files

- `index.js`: options, routes, collections
- `lib/sync.js`: gets webmentions from webmention.io, in the background or when asked
- `lib/storage/webmentions.js`, `lib/storage/blocklist.js`: the database
- `lib/controllers/`: ‘Webmentions’ page (`dashboard.js`), blocklist, manual sync, public address (`api.js`)
- `lib/hcard.js`: looks for the photo of an author on their homepage
- `lib/utils.js`: names, titles, escaping. Largely upstream's
- `lib/blocks.js`: widget for `@rmdes/indiekit-endpoint-site-config`
- `helpers/database.js`: test database that only offers what Indiekit's Collection API does

Run the tests with `npm test`. Don't wrap them in `timeout`: interrupted runs leave a database behind in `/tmp`.

## Collections

- `webmentions`: a copy of each webmention, by `wmId`. `hidden`, and `hiddenReason`: `manual`, `blocklist` (domain), `author` or `quarantine`
- `webmentionBlocklist`: domains. `status` is `quarantined`, or `blocked` if there is none. `reason: "privacy"` means never store
- `webmentionBlockedAuthors`: authors, by `url`. Not in the blocklist, as versions before 1.4.0 would read an author there as their entire domain
- `hcardCache`: photos found, kept for 7 days

## Rules

- **Collection API only.** The plug-in runs on MongoDB and SQLite. There is no `skip`, `distinct`, `$inc`, `$setOnInsert`, no `upsert` on updates, and no `null` in `$in`.
- **The database opens after `init()`**, so look it up each time. There is no `application.mongodbUrl` to test for.
- **Oldest first.** The next sync asks for what is newer than the highest `wmId` stored. A sync that stored the newest first and then failed would leave a gap for good.
- **A sync never changes a decision.** `upsertWebmention()` only sets `hidden` on a new webmention. A full sync has everything before it changes anything, and keeps all if webmention.io returns nothing.
- **Blocked is hidden, not dropped**, so that it can be restored. Only domains removed for privacy are dropped.
- **`sourceDomain` is the domain of the author**, not of the page that sent the webmention, as that is often `brid.gy`. Many authors can share one.
- **Escape.** Webmentions are written by strangers. Frontend components output what they are given with `| safe`, and themes output `content.html`. Use `escapeHtml()`, `sanitiseHtml()` and `safeUrl()`. Documents stored by older versions are made safe when they are read.
- **Dates are ISO strings**, as the `date` filter crashes on anything else. Older documents may have a `Date`: see `ensureISOString()`.

`indiekit-eleventy-theme` reads `/webmentions/api/mentions`, both in the browser and during its build.
