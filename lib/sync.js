/**
 * Background sync from webmention.io
 */

import { discoverAuthorData } from "./hcard.js";
import { getModerationSets } from "./storage/blocklist.js";
import {
  upsertWebmention,
  getMaxWmId,
  deleteByDomain,
  deleteExcept,
  hideByAuthor,
  hideByDomain,
  getDomainsWithMissingPhotos,
  updateAuthorDataByDomain,
} from "./storage/webmentions.js";
import { extractDomain } from "./utils.js";

const PER_PAGE = 100;

let syncState = {
  lastSync: null,
  syncing: false,
  lastError: null,
  mentionsAdded: 0,
  mentionsFiltered: 0,
  mentionsQuarantined: 0,
};

/**
 * Get current sync state
 * @returns {object}
 */
export function getSyncState() {
  return { ...syncState };
}

/**
 * Start background sync
 *
 * Indiekit opens its database after it initiates plug-ins, so look it up each
 * time.
 * @param {object} Indiekit - Indiekit instance
 * @param {object} options - Plugin options
 * @returns {() => void} Stop syncing
 */
export function startSync(Indiekit, options) {
  const sync = () => Indiekit.database && runSync(Indiekit.database, options);

  // Initial sync after delay
  const initial = setTimeout(sync, 10_000);
  const periodic = setInterval(sync, options.syncInterval || 900_000);

  return () => {
    clearTimeout(initial);
    clearInterval(periodic);
  };
}

/**
 * Fetch new mentions
 * @param {object} dbOrIndiekit - Database or Indiekit instance
 * @param {object} options - Plugin options
 * @returns {Promise<object>}
 */
export const runSync = (dbOrIndiekit, options) =>
  sync(dbOrIndiekit, options, false);

/**
 * Fetch all mentions: update those already stored, and remove those that
 * webmention.io no longer has. Hidden mentions stay hidden.
 * @param {object} dbOrIndiekit - Database or Indiekit instance
 * @param {object} options - Plugin options
 * @returns {Promise<object>}
 */
export const runFullSync = (dbOrIndiekit, options) =>
  sync(dbOrIndiekit, options, true);

/**
 * Run a sync
 * @param {object} dbOrIndiekit - Database or Indiekit instance
 * @param {object} options - Plugin options
 * @param {boolean} full - Fetch all mentions, not only new ones
 * @returns {Promise<object>}
 */
async function sync(dbOrIndiekit, options, full) {
  const database = dbOrIndiekit.database || dbOrIndiekit;
  if (!database || typeof database.collection !== "function") {
    syncState.lastError = "No database available";
    return { error: syncState.lastError };
  }

  if (!options.token) {
    syncState.lastError =
      "No token. Set the `token` option or `WEBMENTION_IO_TOKEN`";
    return { error: syncState.lastError };
  }

  if (syncState.syncing) {
    return { error: "Sync already in progress" };
  }

  syncState = {
    ...syncState,
    syncing: true,
    lastError: null,
    mentionsAdded: 0,
    mentionsFiltered: 0,
    mentionsQuarantined: 0,
  };

  try {
    const wmCollection = database.collection("webmentions");
    const { blocked, quarantined, removed } = await getModerationSets(
      database.collection("webmentionBlocklist"),
    );
    const authors = new Set(
      (
        await database.collection("webmentionBlockedAuthors").find({}).toArray()
      ).map(({ url }) => url),
    );

    // Enforce blocks over mentions already stored, not just incoming ones.
    // This only touches mentions not already hidden, so is cheap and
    // idempotent on every cycle.
    for (const domain of removed) {
      await deleteByDomain(wmCollection, domain);
    }
    let sweptHidden = 0;
    for (const domain of blocked) {
      sweptHidden += await hideByDomain(wmCollection, domain, "blocklist");
    }
    for (const url of authors) {
      sweptHidden += await hideByAuthor(wmCollection, url);
    }
    if (sweptHidden > 0) {
      console.log(
        `[Webmentions] Blocklist sweep hid ${sweptHidden} existing mention(s)`,
      );
    }

    const store = async (item) => {
      const domain = extractDomain(item.author?.url || item.url || "");

      if (removed.has(domain)) {
        syncState.mentionsFiltered++;
        return;
      }

      // Hidden mentions are kept, so that they can be restored
      let hiddenReason;
      if (blocked.has(domain)) hiddenReason = "blocklist";
      else if (authors.has(item.author?.url)) hiddenReason = "author";
      else if (quarantined.has(domain)) hiddenReason = "quarantine";

      const isNew = await upsertWebmention(wmCollection, item, {
        hiddenReason,
        update: full,
      });
      if (!isNew) return;

      if (hiddenReason === "blocklist" || hiddenReason === "author") {
        syncState.mentionsFiltered++;
      } else {
        syncState.mentionsAdded++;
        if (hiddenReason) syncState.mentionsQuarantined++;
      }
    };

    let mentionsRemoved = 0;
    if (full) {
      // Have everything before changing anything
      const items = [];
      for await (const page of fetchPages(options)) items.push(...page);

      if (items.length === 0) {
        throw new Error("webmention.io returned no mentions, so kept yours");
      }

      for (const item of items) await store(item);
      mentionsRemoved = await deleteExcept(
        wmCollection,
        new Set(items.map((item) => item["wm-id"])),
      );
    } else {
      const sinceId = await getMaxWmId(wmCollection);
      for await (const page of fetchPages(options, sinceId)) {
        for (const item of page) await store(item);
      }
    }

    // Enrich entries with missing author photos via h-card discovery
    const enriched = await enrichMissingPhotos(database, wmCollection);

    syncState.lastSync = new Date().toISOString();

    console.log(
      `[Webmentions] ${full ? "Full sync" : "Sync"} complete: ${syncState.mentionsAdded} new, ${syncState.mentionsFiltered} filtered, ${syncState.mentionsQuarantined} quarantined, ${mentionsRemoved} removed, ${enriched} enriched`,
    );

    return {
      mentionsAdded: syncState.mentionsAdded,
      mentionsFiltered: syncState.mentionsFiltered,
      mentionsQuarantined: syncState.mentionsQuarantined,
      mentionsRemoved,
      mentionsEnriched: enriched,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    syncState.lastError = message;
    console.error("[Webmentions] Sync failed:", message);
    return { error: message };
  } finally {
    syncState.syncing = false;
  }
}

/**
 * Enrich webmention entries that have missing author photos by discovering
 * h-card data from the source domain's homepage.
 * @param {object} db - Database
 * @param {object} wmCollection - Webmentions collection
 * @returns {Promise<number>} Total entries updated
 */
async function enrichMissingPhotos(db, wmCollection) {
  let totalUpdated = 0;

  try {
    const domains = await getDomainsWithMissingPhotos(wmCollection);

    if (domains.length === 0) return 0;

    const cacheCollection = db.collection("hcardCache");

    for (const domain of domains) {
      const data = await discoverAuthorData(domain, cacheCollection);

      if (data.photoUrl || data.authorUrl) {
        const updated = await updateAuthorDataByDomain(
          wmCollection,
          domain,
          data,
        );
        totalUpdated += updated;

        if (updated > 0) {
          console.log(
            `[Webmentions] Enriched ${updated} entries for ${domain}`,
          );
        }
      }

      // Small delay between domain lookups
      await delay(200);
    }
  } catch (error) {
    console.error("[Webmentions] h-card enrichment error:", error);
  }

  return totalUpdated;
}

/**
 * Fetch mentions, oldest first
 *
 * That way, a sync that fails part way continues where it stopped. Each page
 * is asked for by ID, not number, as mentions come and go in between.
 * @param {object} options - Plugin options (token, domain)
 * @param {number} [sinceId] - Only fetch mentions with a higher ID
 * @yields {Array<object>} JF2 entries
 */
async function* fetchPages(options, sinceId = 0) {
  for (;;) {
    const url = new URL("https://webmention.io/api/mentions.jf2");
    url.searchParams.set("token", options.token);
    url.searchParams.set("domain", options.domain);
    url.searchParams.set("per-page", String(PER_PAGE));
    url.searchParams.set("sort-dir", "up");
    if (sinceId) url.searchParams.set("since_id", String(sinceId));

    const response = await fetch(url.href, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new Error(`webmention.io returned ${response.status}`);
    }

    const items = (await response.json())?.children ?? [];
    yield items;

    // Mentions received in the same second can be in any order, so pages
    // overlap a little
    const next = Math.min(...items.slice(-10).map((item) => item["wm-id"]));
    if (items.length < PER_PAGE || next <= sinceId) return;
    sinceId = next;

    // Rate limit: small delay between pages
    await delay(500);
  }
}

/**
 *
 * @param ms
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
