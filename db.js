import { MongoClient } from "mongodb";

// Single reusable MongoClient for the whole process (fixes TopologyClosed:
// one cached client+promise, never closed per-request, shared by Better Auth
// and business APIs). Cached on globalThis so Vercel/serverless reuse is safe.
const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("MONGODB_URI is not set");
const g = globalThis;
if (!g._pizzaMongoClient) g._pizzaMongoClient = new MongoClient(uri, { maxPoolSize: 10 });
export const mongoClient = g._pizzaMongoClient;
const DB_NAME = process.env.MONGODB_DB || "groupdb";
export const dbName = DB_NAME;

let dbPromise = null, idxPromise = null;
export function getDb() {
  if (!dbPromise) {
    dbPromise = mongoClient.connect().then(() => mongoClient.db(DB_NAME));
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}
export async function collections() {
  const db = await getDb();
  if (!idxPromise) {
    idxPromise = (async () => {
      try {
        await db.collection("transactions").createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true });
        await db.collection("transactions").createIndex({ stripeInvoiceId: 1 }, { unique: true, sparse: true });
        await db.collection("menuItems").createIndex({ status: 1, isActive: 1, price: 1 });
        await db.collection("menuItems").createIndex({ vendorId: 1, status: 1 });
        await db.collection("orders").createIndex({ customerId: 1, status: 1, createdAt: -1 });
        await db.collection("orders").createIndex({ vendorId: 1, status: 1, createdAt: -1 });
        await db.collection("orders").createIndex({ itemId: 1, deliveryDate: 1, customerId: 1 });
      } catch (e) { console.error("index setup:", e.message); idxPromise = null; }
    })();
  }
  await idxPromise;
  return {
    db,
    users: db.collection("user"), // Better Auth collection (verified in DB)
    menuItems: db.collection("menuItems"),
    orders: db.collection("orders"),
    transactions: db.collection("transactions"),
  };
}
