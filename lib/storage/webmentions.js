/**
 * Webmentions storage
 */

import {
  escapeHtml,
  extractDomain,
  ensureISOString,
  normaliseDomain,
  safeUrl,
  sanitiseHtml,
} from "../utils.js";

/**
 * Transform a JF2 webmention entry into our storage format
 * @param {object} item - JF2 entry from webmention.io
 * @returns {object} Document
 */
export function jf2ToDocument(item) {
  let contentHtml = null;
  let contentText = null;

  if (item.content?.html) {
    contentHtml = sanitiseHtml(item.content.html);
  } else if (item.content?.text) {
    // Plain text is not HTML: escape it, or markup in it is stored as HTML and
    // served by the public API to pages that render `content.html` as is
    contentHtml = `<p>${escapeHtml(item.content.text)}</p>`;
  }

  if (item.content?.text) {
    contentText = item.content.text;
  }

  return {
    wmId: item["wm-id"],
    wmReceived:
      ensureISOString(item["wm-received"]) || new Date().toISOString(),
    wmProperty: item["wm-property"],
    wmTarget: item["wm-target"],
    authorName: item.author?.name || null,
    authorUrl: safeUrl(item.author?.url),
    authorPhoto: safeUrl(item.author?.photo),
    sourceUrl: safeUrl(item.url),
    sourceDomain: extractDomain(item.author?.url || item.url || ""),
    published: ensureISOString(item.published),
    contentHtml,
    contentText,
    name: item.name || null,
    hidden: false,
    hiddenAt: null,
    hiddenReason: null,
    syncedAt: new Date().toISOString(),
    raw: item,
  };
}

/**
 * Get a stored document's HTML content, safe to render
 *
 * Earlier versions stored plain text content wrapped in a paragraph without
 * escaping it. Those documents are recognised by that exact shape and
 * escaped on the way out, so they need no migration.
 * @param {object} doc - Stored document
 * @returns {string|null} HTML content
 */
export function getContentHtml(doc) {
  if (doc.contentText && doc.contentHtml === `<p>${doc.contentText}</p>`) {
    return `<p>${escapeHtml(doc.contentText)}</p>`;
  }

  return doc.contentHtml || null;
}

/**
 * Convert a stored document back to JF2 format for the public API
 *
 * URLs are checked again here, as documents stored by earlier versions kept
 * them whatever their scheme.
 * @param {object} doc - Stored document
 * @returns {object} JF2 entry
 */
export function documentToJf2(doc) {
  const contentHtml = getContentHtml(doc);
  const jf2 = {
    type: "entry",
    "wm-id": doc.wmId,
    "wm-received": ensureISOString(doc.wmReceived),
    "wm-property": doc.wmProperty,
    "wm-target": doc.wmTarget,
    author: {
      type: "card",
      name: doc.authorName || "",
      url: safeUrl(doc.authorUrl) || "",
      photo: safeUrl(doc.authorPhoto) || "",
    },
    url: safeUrl(doc.sourceUrl) || "",
    published:
      ensureISOString(doc.published) || ensureISOString(doc.wmReceived),
  };

  if (doc.name) {
    jf2.name = doc.name;
  }

  if (contentHtml || doc.contentText) {
    jf2.content = {};
    if (contentHtml) jf2.content.html = contentHtml;
    if (doc.contentText) jf2.content.text = doc.contentText;
  }

  return jf2;
}

/**
 * Store a webmention, unless it already is
 *
 * What was decided about a stored mention, to hide it or not, is never changed
 * here.
 * @param {object} collection - Collection
 * @param {object} item - JF2 entry
 * @param {object} [options] - Options
 * @param {string} [options.hiddenReason] - Hide a new mention, for this reason
 * @param {boolean} [options.update] - Update a mention already stored
 * @returns {Promise<boolean>} true if inserted (new)
 */
export async function upsertWebmention(collection, item, options = {}) {
  const document = jf2ToDocument(item);
  const { wmId } = document;

  if (!(await collection.findOne({ wmId }))) {
    if (options.hiddenReason) {
      document.hidden = true;
      document.hiddenAt = new Date().toISOString();
      document.hiddenReason = options.hiddenReason;
    }

    await collection.insertOne(document);
    return true;
  }

  if (options.update) {
    const { hidden, hiddenAt, hiddenReason, syncedAt, ...content } = document;
    // These may have been found on the author’s website instead
    if (!content.authorPhoto) delete content.authorPhoto;
    if (!content.authorUrl) delete content.authorUrl;
    await collection.updateOne({ wmId }, { $set: content });
  }

  return false;
}

/**
 * Get webmentions with filters
 * @param {object} collection - Collection
 * @param {object} options - Query options
 * @returns {Promise<{items: Array, total: number}>}
 */
export async function getWebmentions(collection, options = {}) {
  const { target, wmProperty, hiddenReason, showHidden = false } = options;
  const page = Math.max(options.page ?? 0, 0);
  const perPage = Math.max(options.perPage ?? 20, 1);

  const query = {};

  if (!showHidden) {
    query.hidden = { $ne: true };
  }

  if (target) {
    // Match with and without trailing slash
    const targetClean = target.replace(/\/$/, "");
    query.wmTarget = { $in: [targetClean, targetClean + "/"] };
  }

  if (wmProperty) {
    query.wmProperty = wmProperty;
  }

  // The review queue: mentions held because their domain is quarantined.
  if (hiddenReason) {
    query.hiddenReason = hiddenReason;
  }

  const total = await collection.countDocuments(query);
  // Indiekit’s Collection API can’t skip
  const start = page * perPage;
  const items = await collection
    .find(query)
    .sort({ wmReceived: -1 })
    .limit(start + perPage)
    .toArray();

  return { items: items.slice(start), total };
}

/**
 * Get webmention counts
 * @param {object} collection - Collection
 * @returns {Promise<{total: number, hidden: number, quarantined: number, visible: number}>}
 */
export async function getWebmentionCounts(collection) {
  const total = await collection.countDocuments({});
  const hidden = await collection.countDocuments({ hidden: true });
  // Quarantined mentions are a subset of hidden: held for a decision rather
  // than hidden by a block.
  const quarantined = await collection.countDocuments({
    hiddenReason: "quarantine",
  });
  return { total, hidden, quarantined, visible: total - hidden };
}

/**
 * Get the highest wmId in the collection (for incremental sync)
 * @param {object} collection - Collection
 * @returns {Promise<number>} Highest wmId or 0
 */
export async function getMaxWmId(collection) {
  const result = await collection
    .find({})
    .sort({ wmId: -1 })
    .limit(1)
    .toArray();
  return result.length > 0 ? result[0].wmId : 0;
}

/**
 * Hide a webmention
 * @param {object} collection - Collection
 * @param {number} wmId - Webmention ID
 * @param {string} reason - Reason
 */
export async function hideWebmention(collection, wmId, reason = "manual") {
  await collection.updateOne(
    { wmId },
    {
      $set: {
        hidden: true,
        hiddenAt: new Date().toISOString(),
        hiddenReason: reason,
      },
    },
  );
}

/**
 * Unhide a webmention
 * @param {object} collection - Collection
 * @param {number} wmId - Webmention ID
 */
export async function unhideWebmention(collection, wmId) {
  await collection.updateOne(
    { wmId },
    { $set: { hidden: false, hiddenAt: null, hiddenReason: null } },
  );
}

/**
 * Hide all webmentions that match
 * @param {object} collection - Collection
 * @param {object} filter - Filter
 * @param {string} reason - Reason
 * @returns {Promise<number>} Number of mentions hidden
 */
async function hideMatching(collection, filter, reason) {
  const result = await collection.updateMany(
    { ...filter, hidden: { $ne: true } },
    {
      $set: {
        hidden: true,
        hiddenAt: new Date().toISOString(),
        hiddenReason: reason,
      },
    },
  );
  return result.modifiedCount;
}

/**
 * Unhide all webmentions that match
 * @param {object} collection - Collection
 * @param {object} filter - Filter
 * @returns {Promise<number>} Number of mentions unhidden
 */
async function unhideMatching(collection, filter) {
  const result = await collection.updateMany(filter, {
    $set: { hidden: false, hiddenAt: null, hiddenReason: null },
  });
  return result.modifiedCount;
}

/**
 * Hide all webmentions from a domain
 * @param {object} collection - Collection
 * @param {string} domain - Domain to hide
 * @param {string} reason - Reason
 * @returns {Promise<number>} Number of mentions hidden
 */
export const hideByDomain = (collection, domain, reason = "blocklist") =>
  hideMatching(
    collection,
    { sourceDomain: normaliseDomain(domain) ?? domain },
    reason,
  );

/**
 * Unhide webmentions from a domain that were hidden by blocklist
 * @param {object} collection - Collection
 * @param {string} domain - Domain to unhide
 * @returns {Promise<number>} Number of mentions unhidden
 */
export const unhideByDomain = (collection, domain) =>
  unhideMatching(collection, {
    sourceDomain: normaliseDomain(domain) ?? domain,
    hiddenReason: "blocklist",
  });

/**
 * Hide all webmentions from an author
 * @param {object} collection - Collection
 * @param {string} authorUrl - Address of the author
 * @returns {Promise<number>} Number of mentions hidden
 */
export const hideByAuthor = (collection, authorUrl) =>
  hideMatching(collection, { authorUrl }, "author");

/**
 * Unhide webmentions that were hidden by blocking their author
 * @param {object} collection - Collection
 * @param {string} authorUrl - Address of the author
 * @returns {Promise<number>} Number of mentions unhidden
 */
export const unhideByAuthor = (collection, authorUrl) =>
  unhideMatching(collection, { authorUrl, hiddenReason: "author" });

/**
 * Permanently delete all webmentions from a domain (for privacy removal)
 * @param {object} collection - Collection
 * @param {string} domain - Domain
 * @returns {Promise<number>} Number deleted
 */
export async function deleteByDomain(collection, domain) {
  const result = await collection.deleteMany({
    sourceDomain: normaliseDomain(domain) ?? domain,
  });
  return result.deletedCount;
}

/**
 * Delete webmentions that webmention.io no longer has
 * @param {object} collection - Collection
 * @param {Set<number>} keep - IDs of the mentions to keep
 * @returns {Promise<number>} Number deleted
 */
export async function deleteExcept(collection, keep) {
  let deleted = 0;
  for (const { wmId } of await collection.find({}).toArray()) {
    if (keep.has(wmId)) continue;
    await collection.deleteOne({ wmId });
    deleted++;
  }
  return deleted;
}

/**
 * Get distinct source domains that have entries with missing author photos
 * @param {object} collection - Collection
 * @returns {Promise<string[]>} Array of domain strings
 */
export async function getDomainsWithMissingPhotos(collection) {
  const items = await collection
    .find({ $or: [{ authorPhoto: null }, { authorPhoto: "" }] })
    .toArray();
  return [...new Set(items.map((item) => item.sourceDomain).filter(Boolean))];
}

/**
 * Update author photo and URL for all entries from a domain that are missing them
 * @param {object} collection - Collection
 * @param {string} domain - Source domain
 * @param {object} data - Author data to set
 * @param {string} [data.photoUrl] - Author photo URL
 * @param {string} [data.authorUrl] - Author profile URL
 * @returns {Promise<number>} Number of entries updated
 */
export async function updateAuthorDataByDomain(collection, domain, data) {
  // h-card values come from the source domain's own page
  const fields = {
    authorPhoto: safeUrl(data.photoUrl),
    authorUrl: safeUrl(data.authorUrl),
  };

  // Each only where it is missing: several authors can share a domain
  let updated = 0;
  for (const [field, value] of Object.entries(fields)) {
    if (!value) continue;
    const result = await collection.updateMany(
      { sourceDomain: domain, $or: [{ [field]: null }, { [field]: "" }] },
      { $set: { [field]: value } },
    );
    updated = Math.max(updated, result.modifiedCount);
  }

  return updated;
}
