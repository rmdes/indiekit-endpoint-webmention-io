# @rmdes/indiekit-endpoint-webmention-io

View and moderate the webmentions [webmention.io](https://webmention.io) receives for you, from [Indiekit](https://getindiekit.com).

It is a version of `@indiekit/endpoint-webmention-io` that keeps a copy of your webmentions in Indiekit's database, so that you can choose which to show, and your website can read them from Indiekit. If you only want to see which webmentions you received, use `@indiekit/endpoint-webmention-io`. Don't use both.

## Installation

```sh
npm install @rmdes/indiekit-endpoint-webmention-io
```

Add the plug-in to your Indiekit configuration:

```js
export default {
  plugins: ["@rmdes/indiekit-endpoint-webmention-io"],
};
```

Then set the environment variable `WEBMENTION_IO_TOKEN` to the API key from your [webmention.io settings](https://webmention.io/settings).

Requires Node.js 22.1 or later, and a database: MongoDB or SQLite.

## Options

| Option         | Type     | Description                                                                                                  |
| :------------- | :------- | :----------------------------------------------------------------------------------------------------------- |
| `token`        | `string` | Webmention.io API key. _Required_, defaults to `WEBMENTION_IO_TOKEN`.                                        |
| `domain`       | `string` | Domain to get webmentions for, as listed on webmention.io. _Optional_, defaults to that of your publication. |
| `mountPath`    | `string` | Path of the ‘Webmentions’ page. _Optional_, defaults to `/webmentions`.                                      |
| `syncInterval` | `number` | Milliseconds between checks for new webmentions. _Optional_, defaults to `900000` (15 minutes).              |
| `cacheTtl`     | `number` | Seconds browsers and proxies may keep the answers of the public address. _Optional_, defaults to `60`.       |

## Moderation

On the ‘Webmentions’ page, and its blocklist, you can:

- **Hide** a single webmention.
- **Block an author**: hides all their webmentions, now and later.
- **Block a domain**: hides all webmentions from everyone on that domain, now and later. For somebody on a site many people share, such as `bsky.app` or `mastodon.social`, block the author instead.
- **Quarantine a domain**: keeps what it already sent, and holds new webmentions until you have looked at them.
- **Remove a domain for privacy**: deletes all its webmentions, and never stores another. This can't be undone.

Except for the last, all of these can be undone, and hidden webmentions are then shown again.

These only change the copy Indiekit has. Webmention.io keeps its own, and has pages to [delete a webmention](https://webmention.io/dashboard) or [block a domain](https://webmention.io/settings/blocks) there.

## Syncing

New webmentions are fetched every 15 minutes, or when you choose ‘Sync Now’.

‘Full Re-sync’ fetches all of them again. It updates those that have changed, adds any that are missing, and removes those that are no longer on webmention.io. Hidden webmentions stay hidden, and nothing changes if webmention.io can't be reached.

If the author of a webmention has no photo, the plug-in looks for one on the homepage of their website.

## Show webmentions on your website

The webmentions you haven't hidden are public at `/webmentions/api/mentions`, in the [same format](https://github.com/aaronpk/webmention.io#api) as webmention.io:

```js
const url = "https://indiekit.example/webmentions/api/mentions";
const target = encodeURIComponent("https://website.example/notes/1");
const response = await fetch(`${url}?target=${target}`);
const { children } = await response.json();
```

| Parameter     | Description                                                                        |
| :------------ | :--------------------------------------------------------------------------------- |
| `target`      | Address of a post, with or without a slash at the end                              |
| `wm-property` | Type: `in-reply-to`, `like-of`, `repost-of`, `bookmark-of`, `mention-of` or `rsvp` |
| `per-page`    | How many to return. Defaults to `50`, at most `10000`                              |
| `page`        | Page number, starting at `0`                                                       |

If a proxy in front of Indiekit only forwards some paths, add `/webmentions` to them.

## Credits

Based on `@indiekit/endpoint-webmention-io` by [Paul Robert Lloyd](https://paulrobertlloyd.com).

## License

MIT
