/**
 * Blocklist controller
 */

import { getBlocklist, unblockDomain } from "../storage/blocklist.js";
import { unhideByAuthor, unhideByDomain } from "../storage/webmentions.js";
import { ensureISOString } from "../utils.js";

export const blocklistController = {
  /**
   * GET /blocklist - Blocklist management page
   * @param request
   * @param response
   */
  async list(request, response) {
    const { application } = request.app.locals;

    try {
      const database = application.getWebmentionDb();
      let entries = [];
      let authors = [];

      if (database) {
        const collection = database.collection("webmentionBlocklist");
        const raw = await getBlocklist(collection);
        entries = raw.map((entry) => ({
          ...entry,
          blockedAt: ensureISOString(entry.blockedAt),
        }));
        authors = await database
          .collection("webmentionBlockedAuthors")
          .find({})
          .sort({ blockedAt: -1 })
          .toArray();
      }

      response.render("webmentions-blocklist", {
        title: response.locals.__("webmention-io.blocklist.title"),
        entries,
        authors,
        wmEndpoint: application.webmentionEndpoint,
      });
    } catch (error) {
      console.error("[Webmentions] Blocklist error:", error);
      response.status(500).render("error", {
        title: "Error",
        message: "Failed to load blocklist",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },

  /**
   * POST /blocklist/author/delete - Unblock an author
   * @param request
   * @param response
   */
  async unblockAuthor(request, response) {
    const { application } = request.app.locals;

    try {
      const url = String(request.body.url);
      const database = application.getWebmentionDb();

      await database.collection("webmentionBlockedAuthors").deleteOne({ url });
      const unhidden = await unhideByAuthor(
        database.collection("webmentions"),
        url,
      );

      response.redirect(
        application.webmentionEndpoint +
          "/blocklist?unblocked=1&unhidden=" +
          unhidden,
      );
    } catch (error) {
      console.error("[Webmentions] Unblock author error:", error);
      response.redirect(
        application.webmentionEndpoint + "/blocklist?error=unblock-failed",
      );
    }
  },

  /**
   * POST /blocklist/:domain/delete - Unblock a domain
   * @param request
   * @param response
   */
  async unblock(request, response) {
    const { application } = request.app.locals;

    try {
      const domain = decodeURIComponent(request.params.domain);
      const database = application.getWebmentionDb();
      const blockCollection = database.collection("webmentionBlocklist");
      const wmCollection = database.collection("webmentions");

      await unblockDomain(blockCollection, domain);

      // Unhide mentions that were hidden by blocklist (not manual or privacy)
      const unhidden = await unhideByDomain(wmCollection, domain);

      response.redirect(
        application.webmentionEndpoint +
          "/blocklist?unblocked=1&unhidden=" +
          unhidden,
      );
    } catch (error) {
      console.error("[Webmentions] Unblock error:", error);
      response.redirect(
        application.webmentionEndpoint + "/blocklist?error=unblock-failed",
      );
    }
  },
};
