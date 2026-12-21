import sanitize from "sanitize-html";

/**
 * Get mention type from `wm-property`
 * @param {string} wmProperty - Webmention.io `wm-property` value
 * @returns {string} Icon name
 */
export const getMentionType = (wmProperty) => {
  switch (true) {
    case wmProperty === "in-reply-to": {
      return "reply";
    }
    case wmProperty === "like-of": {
      return "like";
    }
    case wmProperty === "repost-of": {
      return "repost";
    }
    case wmProperty === "bookmark-of": {
      return "bookmark";
    }
    case wmProperty === "rsvp": {
      return "rsvp";
    }
    default: {
      return "mention";
    }
  }
};

/**
 * Convert first character of a string to upper case
 * @param {string} string - String to convert
 * @returns {string} String with first character in upper case
 * @example upperFirst("hello world"); // "Hello world"
 */
const upperFirst = (string) => {
  return string.charAt(0).toUpperCase() + string.slice(1);
};

/**
 * Get mention title
 * @param {Pick<WebmentionIoEntry, "wm-property" | "name">} jf2 - JF2
 * @returns {string} Mention title
 */
export const getMentionTitle = (jf2) => {
  let type = getMentionType(jf2["wm-property"]);
  type = upperFirst(type).replace("Rsvp", "RSVP");

  return jf2.name || type;
};

/**
 * Get author name
 * @param {Pick<WebmentionIoEntry, "author" | "url">} jf2 - JF2
 * @returns {string|undefined} Author name
 */
export const getAuthorName = (jf2) => {
  if (jf2.author?.name) {
    return jf2.author.name;
  }

  const url = jf2.author?.url || jf2.url;
  if (!url || !URL.canParse(url)) {
    return url;
  }

  const { hostname, pathname } = new URL(url);
  return hostname + pathname.replace(/\/$/, "");
};

/**
 * Escape text for use in HTML
 *
 * Webmention values (author name, entry name, target, plain text content)
 * come from third-party pages, and the frontend components they are passed
 * to output them with `| safe`, so they must be escaped before they get there.
 * @param {string} [text] - Text
 * @returns {string} Escaped text, empty if there is none
 */
export const escapeHtml = (text) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/**
 * Keep a third-party URL only if it is http(s)
 *
 * Author and source URLs are rendered as links, and escaping does not stop
 * a `javascript:` URL from running when the link is followed.
 * @param {string} [value] - URL
 * @returns {string|null} URL, or null if it is not http(s)
 */
export const safeUrl = (value) => {
  if (!URL.canParse(value)) return null;

  const { protocol } = new URL(value);
  return protocol === "https:" || protocol === "http:" ? value : null;
};

/**
 * Normalise paragraphs
 * @param {string} html - HTML
 * @returns {string} HTML with normalised paragraphs
 */
export const normaliseParagraphs = (html) => {
  html = `<p>${html}</p>`;
  html = html.replaceAll(/<br\s*\/?>\s*<br\s*\/?>/g, "</p><p>");
  return html;
};

/**
 * Sanitise incoming mention HTML
 * @param {string} html - HTML
 * @returns {string} Sanitised HTML
 */
export const sanitiseHtml = (html) => {
  html = normaliseParagraphs(html);
  html = sanitize(html, {
    exclusiveFilter: function (frame) {
      return (
        (frame.tag === "a" &&
          frame.attribs?.href?.includes("brid.gy") &&
          !frame.text.trim()) ||
        (frame.tag === "p" && !frame.text.trim())
      );
    },
    transformTags: {
      h1: "h3",
      h2: "h4",
      h3: "h5",
      h4: "h6",
      h5: "h6",
      h6: "h6",
    },
  });

  return html;
};

/**
 * Ensure a value is an ISO 8601 date string.
 * MongoDB may auto-convert ISO strings to Date objects (BSON Date).
 * The Nunjucks `| date` filter calls `parseISO(string)` which crashes
 * on Date objects with `dateString.split is not a function`.
 * @param {*} value - Date object, ISO string, or null
 * @returns {string|null} ISO string or null
 */
export const ensureISOString = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return null;
};

/**
 * Extract domain from a URL string
 * @param {string} url - URL
 * @returns {string|null} Domain or null
 */
/**
 * Reduce a user-supplied value to the bare hostname stored on a webmention.
 *
 * Mentions carry sourceDomain as a hostname ("rmendes.net"), but the
 * moderation forms hand back whatever the operator had in front of them -
 * often the full author URL ("https://rmendes.net"). Blocking stored that
 * verbatim and matched it verbatim against sourceDomain, so it matched
 * nothing: the blocklist entry appeared, mentionsHidden was 0, and the
 * mentions stayed visible. extractDomain alone will not do, since it returns
 * null for a bare hostname.
 * @param {string} value - Hostname or URL
 * @returns {string|null} Lowercased hostname, or null if unparseable
 */
export const normaliseDomain = (value) => {
  if (!value) return null;

  const trimmed = String(value).trim().toLowerCase();
  if (!trimmed) return null;

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  try {
    return new URL(withScheme).hostname || null;
  } catch {
    return null;
  }
};

export const extractDomain = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};
