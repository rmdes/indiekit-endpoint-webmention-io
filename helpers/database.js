import { getMongodbClient } from "@indiekit/util";
import { MongoMemoryServer } from "mongodb-memory-server";

/**
 * Only offer what Indiekit’s Collection API does, so that a test fails on
 * anything SQLite, or the next version of Indiekit, has no answer for.
 * @param {object} collection - MongoDB collection
 * @returns {object} Collection
 */
const collectionApi = (collection) => {
  const check = (value) => {
    for (const [key, condition] of Object.entries(value ?? {})) {
      if (key === "$or") {
        condition.forEach((filter) => check(filter));
      } else if (condition === undefined) {
        throw new TypeError(`undefined in filter: ${key}`);
      } else if (condition?.$in?.includes(null)) {
        throw new TypeError("null in $in");
      }
    }
    return value;
  };
  const checkUpdate = (update, options) => {
    if (options) throw new TypeError("updateOne() takes no options");
    for (const key of Object.keys(update)) {
      if (!["$set", "$addToSet", "$pull"].includes(key))
        throw new TypeError(`${key} is not supported`);
    }
    return update;
  };

  return {
    find(filter, options) {
      if (options) throw new TypeError("find() takes no options here");
      const cursor = collection.find(check(filter));
      const api = {
        sort: (sort) => (cursor.sort(sort), api),
        limit: (limit) => (cursor.limit(limit), api),
        toArray: () => cursor.toArray(),
      };
      return api;
    },
    findOne: (filter) => collection.findOne(check(filter)),
    insertOne: (document) => collection.insertOne(document),
    insertMany: (documents) => collection.insertMany(documents),
    replaceOne: (filter, document, options) =>
      collection.replaceOne(check(filter), document, options),
    updateOne: (filter, update, options) =>
      collection.updateOne(check(filter), checkUpdate(update, options)),
    updateMany: (filter, update, options) =>
      collection.updateMany(check(filter), checkUpdate(update, options)),
    deleteOne: (filter) => collection.deleteOne(check(filter)),
    deleteMany: (filter) => collection.deleteMany(check(filter)),
    countDocuments: (filter) => collection.countDocuments(check(filter)),
  };
};

/**
 * Local stand-in for `@indiekit-test/database`, a private workspace package in
 * the Indiekit monorepo that cannot be depended on from here.
 *
 * The MongoDB version comes from `@indiekit/util`, which is where Indiekit
 * pins it, rather than being pinned again here.
 * @returns {Promise<object>} Test database
 */
export const testDatabase = async () => {
  const mongoServer = await MongoMemoryServer.create();
  const mongoUri = mongoServer.getUri();
  const { client } = await getMongodbClient(mongoUri);
  const native = client.db();
  const database = {
    collection: (name) => collectionApi(native.collection(name)),
  };

  return { client, database, mongoServer, mongoUri };
};
