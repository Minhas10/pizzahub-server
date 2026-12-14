// Demo seed: two display vendors + menu items (approved/pending/rejected).
// Run: node seed.js   (idempotent by itemName+vendorId)
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.MONGODB_DB || "groupdb");
const users = db.collection("user"), items = db.collection("menuItems");

async function vendor(email, name, businessName, location, plan) {
  let v = await users.findOne({ email });
  if (!v) {
    const doc = { name, email, emailVerified: false, image: "", role: "vendor", isBlocked: false, businessName, restaurantLocation: location, phone: "+8801700000000", subscriptionPlan: plan, subscriptionExpiresAt: plan === "premium" ? new Date(Date.now() + 25 * 864e5) : null, cancelAtPeriodEnd: false, createdAt: new Date(), updatedAt: new Date() };
    const r = await users.insertOne(doc); v = { ...doc, _id: r.insertedId };
  }
  return v;
}
const slice = vendor("slicehouse@pizzahub.local", "Slice House", "Slice House Dhaka", "Dhanmondi, Dhaka", "premium").then(async v => v);
const oven = await vendor("ovenfresh@pizzahub.local", "Oven Fresh", "Oven Fresh Chattogram", "GEC Circle, Chattogram", "free");
const sliceV = await slice;

const U = id => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=900&q=80`;
const DATA = [
  [sliceV, "Pepperoni Blast", "Meat Lovers", "Loaded pepperoni, mozzarella and oregano on hand-tossed dough.", 14.99, "Dhanmondi, Dhaka", U("1513104890138-7c749659a591"), "approved"],
  [sliceV, "Margherita Classica", "Classic Pizzas", "San Marzano tomato, fresh mozzarella and basil.", 11.49, "Dhanmondi, Dhaka", U("1574071318508-1cdbab80d002"), "approved"],
  [sliceV, "Veggie Supreme", "Vegetarian Pizzas", "Bell peppers, mushrooms, onions, sweet corn and olives.", 12.99, "Uttara, Dhaka", U("1565299624946-b28f40a0ae38"), "approved"],
  [sliceV, "BBQ Chicken Feast", "Specialty / Gourmet Pizzas", "Smoky BBQ chicken, red onion and mozzarella drizzle.", 16.99, "Gulshan, Dhaka", U("1571407970349-bc81e7e96d47"), "approved"],
  [oven, "Cheese Burst Classic", "Classic Pizzas", "Double mozzarella core with a golden crust.", 10.99, "GEC Circle, Chattogram", U("1590947132387-155cc02f3212"), "approved"],
  [oven, "Spicy Meat Lovers", "Meat Lovers", "Beef, chicken pepperoni, jalapeños and chili oil.", 15.49, "GEC Circle, Chattogram", U("1585238342024-78d387f4a707"), "approved"],
  [oven, "Garlic Bread Sticks", "Sides & Appetizers", "Buttery garlic sticks with herb dip.", 4.99, "Agrabad, Chattogram", U("1573140247632-f8fd74997d5c"), "approved"],
  [sliceV, "Tiramisu Cup", "Beverages & Desserts", "Espresso-soaked layers with mascarpone.", 5.99, "Dhanmondi, Dhaka", U("1551024506-0bccd828d307"), "approved"],
  [oven, "Mango Fusion Cooler", "Beverages & Desserts", "Chilled mango cooler — awaiting review.", 3.49, "Agrabad, Chattogram", U("1546173159-315724a31696"), "pending"],
  [sliceV, "Old Promo Pie", "Classic Pizzas", "Discontinued item kept out of the public menu.", 9.99, "Uttara, Dhaka", U("1604382354936-07c5d9983bd3"), "rejected"],
];
let n = 0;
for (const [v, itemName, category, description, price, location, img, status] of DATA) {
  const exists = await items.findOne({ vendorId: String(v._id), itemName });
  if (!exists) { await items.insertOne({ vendorId: String(v._id), itemName, category, description, price, location, images: [img], status, isActive: status !== "rejected", createdAt: new Date(Date.now() - Math.random() * 5 * 864e5), updatedAt: new Date() }); n++; }
}
console.log(`Seeded ${n} new items. Vendors: ${sliceV.email}, ${oven.email}`);
await client.close();
