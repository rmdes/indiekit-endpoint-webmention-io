import { strict as assert } from "node:assert";
import { after, beforeEach, describe, it, mock } from "node:test";

import { testDatabase } from "../../helpers/database.js";

import { clearMemoryCache } from "../../lib/hcard.js";
import { blockDomain } from "../../lib/storage/blocklist.js";
import {
  deleteByDomain,
  hideWebmention,
  unhideByDomain,
} from "../../lib/storage/webmentions.js";
import {
  getSyncState,
  runFullSync,
  runSync,
  startSync,
} from "../../lib/sync.js";

const { client, database, mongoServer } = await testDatabase();

const options = { token: "token", domain: "website.example" };

/**
 * A JF2 entry as webmention.io returns it.
 * @param {number} id - Webmention id
 * @param {string} [author] - Author domain
 * @returns {object} JF2 entry
 */
const mention = (id, author = "alice.example") => ({
  "wm-id": id,
  "wm-received": "2026-08-01T10:00:00.000Z",
  "wm-property": "in-reply-to",
  "wm-target": "https://website.example/notes/one/",
  author: {
    name: "Alice",
    url: `https://${author}/`,
    photo: `https://${author}/p.jpg`,
  },
  url: `https://${author}/reply/${id}`,
  content: { text: "Nice post" },
});

/**
 * Stub `fetch`, routing webmention.io requests to the given pages and any
 * other request (h-card discovery) to an empty page.
 * @param {Array<Array>} pages - Successive pages of entries
 * @returns {ReturnType<typeof mock.fn>} The mock, for call assertions
 */
const stubFetch = (pages) => {
  let call = 0;
  const fetchMock = mock.fn(async (url) => {
    if (!String(url).includes("webmention.io")) {
      return {
        ok: true,
        headers: { get: () => "text/html" },
        text: async () => "",
      };
    }

    const children = pages[call] ?? [];
    call++;
    return { ok: true, json: async () => ({ children }) };
  });
  globalThis.fetch = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (fetchMock)
  );
  return fetchMock;
};

describe("endpoint-webmention-io/lib/sync", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    clearMemoryCache();
    await database.collection("webmentions").deleteMany({});
    await database.collection("webmentionBlocklist").deleteMany({});
    await database.collection("webmentionBlockedAuthors").deleteMany({});
    mock.method(console, "log", () => {});
    mock.method(console, "error", () => {});
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    await client.close();
    await mongoServer.stop();
  });

  it("Reports an error without a database", async () => {
    const result = await runSync({}, options);

    assert.equal(result.error, "No database available");
    assert.equal(getSyncState().lastError, "No database available");
  });

  it("Accepts an Indiekit instance or a database", async () => {
    stubFetch([[mention(1)]]);

    const result = await runSync({ database }, options);

    assert.equal(result.mentionsAdded, 1);
  });

  it("Stores the mentions it fetches", async () => {
    stubFetch([[mention(1), mention(2)]]);

    const result = await runSync(database, options);

    assert.equal(result.mentionsAdded, 2);
    assert.equal(await database.collection("webmentions").countDocuments(), 2);
  });

  it("Counts a mention already stored as not added", async () => {
    stubFetch([[mention(1)]]);
    await runSync(database, options);
    stubFetch([[mention(1)]]);

    const result = await runSync(database, options);

    assert.equal(result.mentionsAdded, 0);
    assert.equal(await database.collection("webmentions").countDocuments(), 1);
  });

  // The blocklist page says that nothing is deleted, and that unblocking a
  // domain restores its mentions. That includes those that came in between.
  it("Hides mentions from a blocked domain, and restores them", async () => {
    const collection = database.collection("webmentions");
    await blockDomain(
      database.collection("webmentionBlocklist"),
      "spam.example",
    );
    stubFetch([[mention(1, "alice.example"), mention(2, "spam.example")]]);

    const result = await runSync(database, options);

    assert.equal(result.mentionsAdded, 1);
    assert.equal(result.mentionsFiltered, 1);
    assert.equal(await collection.countDocuments({ hidden: true }), 1);

    await unhideByDomain(collection, "spam.example");
    assert.equal(await collection.countDocuments({ hidden: true }), 0);
  });

  it("Never stores mentions from a domain removed for privacy", async () => {
    const collection = database.collection("webmentions");
    await blockDomain(
      database.collection("webmentionBlocklist"),
      "private.example",
      "privacy",
    );
    stubFetch([[mention(1, "private.example")]]);

    const result = await runSync(database, options);

    assert.equal(result.mentionsFiltered, 1);
    assert.equal(await collection.countDocuments(), 0);
  });

  // If it was removed while a sync was running
  it("Deletes what is left of a domain removed for privacy", async () => {
    const collection = database.collection("webmentions");
    stubFetch([[mention(1, "private.example")]]);
    await runSync(database, options);
    await blockDomain(
      database.collection("webmentionBlocklist"),
      "private.example",
      "privacy",
    );
    stubFetch([[]]);

    await runSync(database, options);

    assert.equal(await collection.countDocuments(), 0);
  });

  it("Hides new mentions from a blocked author, not from others there", async () => {
    const collection = database.collection("webmentions");
    const by = (id, name) => ({
      ...mention(id),
      author: { name, url: `https://social.example/@${name}` },
    });
    await database
      .collection("webmentionBlockedAuthors")
      .insertOne({ url: "https://social.example/@spam" });
    stubFetch([[by(1, "spam"), by(2, "friend")]]);

    await runSync(database, options);

    const hidden = await collection.find({ hidden: true }).toArray();
    assert.deepEqual(
      hidden.map(({ wmId, hiddenReason }) => [wmId, hiddenReason]),
      [[1, "author"]],
    );
  });

  // Newest first, a sync that failed part way stored the highest id, and
  // the next one only asked for mentions after it.
  it("Continues where a sync that failed part way stopped", async () => {
    const all = Array.from({ length: 250 }, (_, index) => mention(index + 1));
    const serve = (failAfter) => {
      let calls = 0;
      globalThis.fetch = async (url) => {
        const { host, searchParams } = new URL(url);
        if (host !== "webmention.io") return new Response("");
        if (calls++ === failAfter) return new Response("", { status: 502 });
        assert.equal(searchParams.get("sort-dir"), "up");
        const since = Number(searchParams.get("since_id"));
        return Response.json({
          children: all.filter((item) => item["wm-id"] > since).slice(0, 100),
        });
      };
    };

    serve(1);
    assert.match((await runSync(database, options)).error, /502/);
    serve();
    await runSync(database, options);

    assert.equal(
      await database.collection("webmentions").countDocuments(),
      250,
    );
  });

  // Mentions received in the same second can come in any order
  it("Doesn’t miss a mention that is out of order between pages", async () => {
    const ids = Array.from({ length: 99 }, (_, index) => index + 1);
    const all = [...ids, 101, 100, 102].map((id) => mention(id));
    globalThis.fetch = async (url) => {
      const since = Number(new URL(url).searchParams.get("since_id"));
      return Response.json({
        children: all.filter((item) => item["wm-id"] > since).slice(0, 100),
      });
    };

    await runSync(database, options);

    assert.equal(
      await database.collection("webmentions").countDocuments(),
      102,
    );
  });

  it("Needs a token", async () => {
    const fetchMock = stubFetch([[]]);

    const result = await runSync(database, { domain: "website.example" });

    assert.match(result.error, /No token/);
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  describe("full sync", () => {
    const collection = database.collection("webmentions");

    it("Keeps what was hidden by hand", async () => {
      stubFetch([[mention(1), mention(2)]]);
      await runSync(database, options);
      await hideWebmention(collection, 1);
      stubFetch([[mention(1), mention(2)]]);

      await runFullSync(database, options);

      const { hidden, hiddenReason } = await collection.findOne({ wmId: 1 });
      assert.deepEqual([hidden, hiddenReason], [true, "manual"]);
    });

    it("Updates, adds and removes mentions", async () => {
      stubFetch([[mention(1), mention(3)]]);
      await runSync(database, options);
      const edited = { ...mention(1), content: { text: "Edited" } };
      stubFetch([[edited, mention(2)]]);

      const result = await runFullSync(database, options);

      const stored = await collection.find({}).sort({ wmId: 1 }).toArray();
      assert.deepEqual(
        stored.map(({ wmId, contentText }) => [wmId, contentText]),
        [
          [1, "Edited"],
          [2, "Nice post"],
        ],
      );
      assert.equal(result.mentionsAdded, 1);
      assert.equal(result.mentionsRemoved, 1);
    });

    it("Keeps a photo found on the author’s website", async () => {
      const item = mention(1);
      delete item.author.photo;
      stubFetch([[item]]);
      await runSync(database, options);
      const photo = "https://alice.example/me.jpg";
      await collection.updateOne({ wmId: 1 }, { $set: { authorPhoto: photo } });
      stubFetch([[item]]);

      await runFullSync(database, options);

      const { authorPhoto } = await collection.findOne({ wmId: 1 });
      assert.equal(authorPhoto, photo);
    });

    it("Keeps everything if webmention.io fails or has nothing", async () => {
      stubFetch([[mention(1)]]);
      await runSync(database, options);

      globalThis.fetch = async () => new Response("", { status: 502 });
      assert.match((await runFullSync(database, options)).error, /502/);
      assert.equal(await collection.countDocuments(), 1);

      stubFetch([[]]);
      assert.match((await runFullSync(database, options)).error, /no mentions/);
      assert.equal(await collection.countDocuments(), 1);
    });

    it("Doesn’t bring back a domain removed for privacy", async () => {
      stubFetch([[mention(1, "private.example"), mention(2)]]);
      await runSync(database, options);
      await deleteByDomain(collection, "private.example");
      await blockDomain(
        database.collection("webmentionBlocklist"),
        "private.example",
        "privacy",
      );
      stubFetch([[mention(1, "private.example"), mention(2)]]);

      await runFullSync(database, options);

      assert.equal(await collection.countDocuments(), 1);
    });
  });

  it("Syncs in the background once the database is open", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const fetchMock = stubFetch([[]]);
    const Indiekit = { database: false };
    const stop = startSync(Indiekit, { ...options, syncInterval: 60_000 });
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    t.mock.timers.tick(10_000);
    await settle();
    assert.equal(fetchMock.mock.callCount(), 0);

    Indiekit.database = database;
    t.mock.timers.tick(50_000);
    for (let turn = 0; turn < 5000; turn++) {
      await settle();
      if (fetchMock.mock.callCount() && !getSyncState().syncing) break;
    }

    stop();
    t.mock.timers.tick(120_000);
    await settle();
    assert.equal(fetchMock.mock.callCount(), 1);
  });

  it("Asks only for mentions newer than the highest already stored", async () => {
    stubFetch([[mention(5)]]);
    await runSync(database, options);

    const fetchMock = stubFetch([[]]);
    await runSync(database, options);

    const url = String(fetchMock.mock.calls[0].arguments[0]);
    assert.match(url, /since_id=5/);
  });

  it("Sends no since_id on the first sync", async () => {
    const fetchMock = stubFetch([[]]);

    await runSync(database, options);

    const url = String(fetchMock.mock.calls[0].arguments[0]);
    assert.equal(url.includes("since_id"), false);
  });

  it("Stops when a page comes back empty", async () => {
    const fetchMock = stubFetch([[]]);

    await runSync(database, options);

    assert.equal(
      fetchMock.mock.callCount(),
      1,
      "does not ask for a second page",
    );
  });

  it("Recovers from a failing request", async () => {
    globalThis.fetch = mock.fn(async () => {
      throw new Error("ETIMEDOUT");
    });

    const result = await runSync(database, options);

    assert.equal(result.error, "ETIMEDOUT");
    assert.equal(getSyncState().syncing, false, "does not stay locked");
  });

  it("Reports the error webmention.io returned", async () => {
    globalThis.fetch = /** @type {typeof fetch} */ (
      /** @type {unknown} */ (mock.fn(async () => ({ ok: false, status: 401 })))
    );

    const result = await runSync(database, options);

    assert.equal(result.error, "webmention.io returned 401");
  });

  it("Records the time of a completed sync", async () => {
    stubFetch([[mention(1)]]);

    await runSync(database, options);

    assert.ok(Date.parse(getSyncState().lastSync));
    assert.equal(getSyncState().lastError, null);
  });

  it("Returns a copy of the state, not the state itself", () => {
    const state = getSyncState();
    state.syncing = "tampered";

    assert.notEqual(getSyncState().syncing, "tampered");
  });
});
