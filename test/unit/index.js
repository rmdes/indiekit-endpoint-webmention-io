import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import WebmentionEndpoint from "../../index.js";

const setup = (options) => {
  const collections = {};
  const endpoint = new WebmentionEndpoint(options);
  const Indiekit = {
    config: { application: {} },
    database: false,
    publication: { me: "https://website.example/" },
    addEndpoint() {},
    addCollection: (name, indexes) => (collections[name] = indexes),
  };
  endpoint.init(Indiekit);
  endpoint.destroy();
  return { application: Indiekit.config.application, collections };
};

describe("endpoint-webmention-io", () => {
  it("Uses the domain of the publication", () => {
    const { application } = setup({ token: "token" });
    assert.equal(application.webmentionConfig.domain, "website.example");
  });

  it("Uses the `domain` option", () => {
    const { application } = setup({ token: "token", domain: "other.example" });
    assert.equal(application.webmentionConfig.domain, "other.example");
  });

  it("Declares its collections, with their indexes", () => {
    const { collections } = setup({ token: "token" });
    assert.deepEqual(Object.keys(collections).sort(), [
      "hcardCache",
      "webmentionBlockedAuthors",
      "webmentionBlocklist",
      "webmentions",
    ]);
    assert.deepEqual(collections.webmentions[0], {
      key: { wmId: 1 },
      unique: true,
    });
  });
});
