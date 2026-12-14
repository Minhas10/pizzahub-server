import express from "express";
import "dotenv/config";
import cors from "cors";
import multer from "multer";
import Stripe from "stripe";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";

const app = express();
const PORT = process.env.PORT || 8000;
const CLIENT_URL = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

// ---------- MongoDB connection + collections (inlined; was db.js) ----------
// Single reusable MongoClient for the whole process (fixes TopologyClosed:
// one cached client+promise, never closed per-request). Cached on globalThis
// so Vercel/serverless reuse is safe.
const mongoUri = process.env.MONGODB_URI;
if (!mongoUri) throw new Error("MONGODB_URI is not set");
const g = globalThis;
if (!g._pizzaMongoClient) g._pizzaMongoClient = new MongoClient(mongoUri, { maxPoolSize: 10 });
const mongoClient = g._pizzaMongoClient;
const DB_NAME = process.env.MONGODB_DB || "groupdb";

let dbPromise = null, idxPromise = null;
function getDb() {
  if (!dbPromise) {
    dbPromise = mongoClient.connect().then(() => mongoClient.db(DB_NAME));
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}
async function collections() {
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

app.use(cors({ origin: [CLIENT_URL, "http://localhost:3001"], credentials: true }));
// Better Auth lives in the client repo's Next.js route handler
// (pizzahub-client/src/app/api/auth/[...all]/route.js) at the owner's
// request. This server only verifies its JWTs via JWKS (see getJwks).
app.use(express.json({ limit: "2mb" }));

const CATEGORIES = ["Classic Pizzas","Vegetarian Pizzas","Meat Lovers","Specialty / Gourmet Pizzas","Sides & Appetizers","Beverages & Desserts"];
const CAT_SLUGS = Object.fromEntries(CATEGORIES.map(c=>[c.toLowerCase().replace(/[^a-z]+/g,"-").replace(/^-|-$/g,""),c]));
function normCategory(v){ if(!v) return null; const s=String(v).trim(); if(CATEGORIES.includes(s)) return s; return CAT_SLUGS[s.toLowerCase().replace(/[^a-z]+/g,"-").replace(/^-|-$/g,"")]||null; }
const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const fail = (res,code,msg)=>res.status(code).json({error:msg,message:msg});
const validId = id => { try { return new ObjectId(id); } catch { return null; } };

// ---------- JWT verification (JWKS from the Next auth origin; signature+expiry via jose) ----------
let jwks=null;
const getJwks=()=> jwks || (jwks=createRemoteJWKSet(new URL(`${CLIENT_URL}/api/auth/jwks`)));
async function verifyToken(req,res,next){
  const h=req.headers.authorization||"";
  const token=h.startsWith("Bearer ")?h.slice(7):null;
  if(!token) return fail(res,401,"Unauthorized: missing token");
  try{
    const {payload}=await jwtVerify(token,getJwks());
    if(!payload.sub) return fail(res,401,"Unauthorized: invalid token");
    req.userId=String(payload.sub); req.jwtPayload=payload;
    const {users}=await collections();
    let dbUser=await users.findOne({_id: validId(req.userId) || req.userId});
    if(!dbUser) dbUser=await users.findOne({id:req.userId}).catch(()=>null);
    if(!dbUser) return fail(res,401,"Unauthorized: user not found");
    // defaults for legacy Better Auth users created before PizzaHub fields
    const defaults={};
    if(!dbUser.role) defaults.role="customer";
    if(dbUser.subscriptionPlan===undefined) defaults.subscriptionPlan="free";
    if(dbUser.isBlocked===undefined) defaults.isBlocked=false;
    if(Object.keys(defaults).length){ await users.updateOne({_id:dbUser._id},{$set:defaults}); Object.assign(dbUser,defaults); }
    if(dbUser.isBlocked) return fail(res,403,"Account is blocked");
    req.dbUser=dbUser;
    next();
  }catch(e){ return fail(res,401,"Unauthorized: invalid or expired token"); }
}
async function optionalAuth(req,res,next){
  const h=req.headers.authorization||"";
  if(!h.startsWith("Bearer ")) { req.dbUser=null; return next(); }
  try{ const {payload}=await jwtVerify(h.slice(7),getJwks()); const {users}=await collections();
    req.userId=String(payload.sub); req.dbUser=await users.findOne({_id: validId(req.userId)||req.userId}); }catch{ req.dbUser=null; }
  next();
}
const requireRole=(...roles)=>(req,res,next)=>{ if(!req.dbUser) return fail(res,401,"Unauthorized"); if(!roles.includes(req.dbUser.role)) return fail(res,403,"Forbidden: insufficient role"); next(); };

function pubUser(u){ if(!u) return null; return {id:String(u._id),name:u.name||"",email:u.email||"",image:u.image||"",role:u.role||"customer",isBlocked:!!u.isBlocked,businessName:u.businessName||"",restaurantLocation:u.restaurantLocation||"",phone:u.phone||"",subscriptionPlan:u.subscriptionPlan||"free",subscriptionExpiresAt:u.subscriptionExpiresAt||null,stripeCustomerId:u.stripeCustomerId||null,stripeSubscriptionId:u.stripeSubscriptionId||null,cancelAtPeriodEnd:!!u.cancelAtPeriodEnd,createdAt:u.createdAt||null}; }
function serItem(d,vendor){ return d?{id:String(d._id),vendorId:String(d.vendorId),itemName:d.itemName,category:d.category,description:d.description,price:Number(d.price),location:d.location,images:d.images||[],image:(d.images&&d.images[0])||"",status:d.status,isActive:d.isActive!==false,vendorName:vendor?.businessName||vendor?.name||"PizzaHub Vendor",vendorEmail:vendor?.email||"",vendorPremium:vendor?.subscriptionPlan==="premium",createdAt:d.createdAt,updatedAt:d.updatedAt}:null; }
async function attachVendors(items){
  const {users}=await collections(); const ids=[...new Set(items.map(i=>String(i.vendorId)))];
  const docs=await users.find({_id:{$in:ids.map(id=>validId(id)||id)}}).toArray();
  const map=new Map(docs.map(d=>[String(d._id),d])); return items.map(i=>serItem(i,map.get(String(i.vendorId))));
}

// ---------- Stripe ----------
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
let priceCache=null;
async function getPremiumPrice(){
  if(!stripe) throw new Error("Stripe is not configured");
  if(priceCache) return priceCache;
  const configured=process.env.STRIPE_PRICE_ID;
  if(!configured) throw new Error("STRIPE_PRICE_ID is not configured");
  let price=await stripe.prices.retrieve(configured);
  if(price.type!=="recurring"){
    // Subscription mode REQUIRES a recurring Price. Never silently substitute
    // or create another price: fail loudly so the operator fixes
    // STRIPE_PRICE_ID in Stripe (create a recurring monthly Price on the
    // Premium product and configure its ID server-side).
    // NOTE: price_1UmSo9FdOUpKZxsuo9ttI9mg (supplied by the project owner)
    // was verified in Stripe as one_time USD 200.00, recurring:null — it
    // cannot be used here. The configured env price must be recurring.
    throw new Error(`STRIPE_PRICE_ID ${configured} is a one-time Price (${price.currency} ${price.unit_amount}); Premium Checkout uses subscription mode and requires a recurring Price. Create a recurring monthly Price for the Premium product in Stripe and set STRIPE_PRICE_ID to it.`);
  }
  if(!price.active) throw new Error("Premium Stripe price is inactive");
  priceCache=price; return price;
}
const periodEndOf=sub=>{ const s=sub?.items?.data?.[0]?.current_period_end||sub?.current_period_end; return s?new Date(s*1000):null; };
async function recordTransaction(tx){
  const {transactions}=await collections();
  const doc={plan:"premium",createdAt:new Date(),verifiedAt:new Date(),...tx};
  try{ await transactions.updateOne({stripeSessionId:tx.stripeSessionId||"__none_"+Math.random()},{$setOnInsert:doc},{upsert:true}); }
  catch{ /* unique race: already recorded */ }
  if(tx.stripeInvoiceId){ try{ await transactions.updateOne({stripeInvoiceId:tx.stripeInvoiceId},{$setOnInsert:doc},{upsert:true}); }catch{} }
}
async function syncSubscription(dbUser){
  if(!stripe||!dbUser?.stripeSubscriptionId) return dbUser;
  const {users,transactions}=await collections();
  const sub=await stripe.subscriptions.retrieve(dbUser.stripeSubscriptionId,{expand:["latest_invoice"]});
  const end=periodEndOf(sub);
  const active=["active","trialing"].includes(sub.status) && (!end||end>new Date());
  const patch={subscriptionExpiresAt:end};
  patch.subscriptionPlan=active?"premium":"free";
  patch.cancelAtPeriodEnd=!!sub.cancel_at_period_end;
  await users.updateOne({_id:dbUser._id},{$set:patch});
  if(active && sub.latest_invoice && sub.latest_invoice.status==="paid" && sub.latest_invoice.id){
    const already=await transactions.findOne({stripeInvoiceId:sub.latest_invoice.id});
    if(!already) await recordTransaction({vendorId:String(dbUser._id),amount:(sub.latest_invoice.amount_paid??0)/100,currency:sub.latest_invoice.currency||"usd",stripeSessionId:sub.latest_invoice.id+"-sync",stripeInvoiceId:sub.latest_invoice.id,stripeSubscriptionId:sub.id,status:"paid"});
  }
  return {...dbUser,...patch};
}
async function effectiveVendor(req){ // sync premium before granting premium benefits
  let u=req.dbUser; if(u.role==="vendor"&&u.stripeSubscriptionId){ try{ u=await syncSubscription(u); req.dbUser=u; }catch(e){ console.error("sync:",e.message);} }
  if(u.subscriptionPlan==="premium"&&u.subscriptionExpiresAt&&new Date(u.subscriptionExpiresAt)<new Date()&&u.stripeSubscriptionId){ /* sync already handled */ }
  return u;
}
async function freeLimitReached(vendorId){
  const {menuItems}=await collections();
  return menuItems.countDocuments({vendorId:String(vendorId),isActive:true,status:{$in:["pending","approved"]}});
}

// ---------- Health / Me ----------
app.get("/",(req,res)=>res.json({name:"PizzaHub API",ok:true}));
app.get("/api/health",async(req,res)=>{ await collections().catch(()=>{}); res.json({ok:true}); });
app.get("/api/me",verifyToken,async(req,res)=>{
  let u=req.dbUser; if(u.role==="vendor") u=await effectiveVendor({...req,dbUser:u}).catch(()=>u);
  res.json({user:pubUser(u)});
});
app.patch("/api/me/profile",verifyToken,async(req,res)=>{
  const {users}=await collections(); const allowed={};
  for(const k of ["name","image","businessName","restaurantLocation","phone"]) if(typeof req.body?.[k]==="string") allowed[k]=req.body[k].trim().slice(0,300);
  // role / subscriptionPlan / isBlocked are deliberately NOT updatable here
  await users.updateOne({_id:req.dbUser._id},{$set:{...allowed,updatedAt:new Date()}});
  res.json({user:pubUser({...req.dbUser,...allowed})});
});
app.post("/api/me/onboarding-role",verifyToken,async(req,res)=>{
  const role=req.body?.role; if(!["customer","vendor"].includes(role)) return fail(res,400,"Role must be customer or vendor");
  if(req.dbUser.roleAssignedAt) return fail(res,403,"Role already assigned and cannot be changed");
  const {users}=await collections();
  await users.updateOne({_id:req.dbUser._id},{$set:{role,roleAssignedAt:new Date()}});
  res.json({user:pubUser({...req.dbUser,role})});
});

// ---------- ImgBB ----------
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024},fileFilter:(req,file,cb)=>{
  if(!["image/jpeg","image/png","image/webp"].includes(file.mimetype)) return cb(new Error("Only JPG, PNG or WebP images are allowed"));
  cb(null,true);}});
async function handleImageUpload(req,res){
  if(!req.file) return fail(res,400,"Image file is required");
  const key=process.env.IMGBB_API_KEY; if(!key) return fail(res,500,"ImgBB is not configured on server");
  const form=new FormData(); form.append("image",new Blob([req.file.buffer],{type:req.file.mimetype}),req.file.originalname||"image.jpg");
  const r=await fetch("https://api.imgbb.com/1/upload?key="+encodeURIComponent(key),{method:"POST",body:form});
  const j=await r.json().catch(()=>null);
  if(!r.ok||!j?.data?.url) return fail(res,502,"ImgBB upload failed");
  res.json({url:j.data.url,displayUrl:j.data.display_url||j.data.url,thumb:j.data.thumb?.url||j.data.url});
}
app.post("/api/upload/menu-image",verifyToken,requireRole("vendor"),upload.single("image"),(req,res,next)=>{ if(req.file) return handleImageUpload(req,res); if(req.fileError) return fail(res,400,req.fileError.message); next(); },handleImageUpload);
app.post("/api/upload/image",verifyToken,upload.single("image"),handleImageUpload);
app.use((err,req,res,next)=>{ if(err?.message?.includes("Only JPG")) return fail(res,400,err.message); if(err?.code==="LIMIT_FILE_SIZE") return fail(res,400,"Image must be smaller than 5 MB"); next(err); });

// ---------- Menu items ----------
app.get("/api/menu-items",async(req,res)=>{
  try{
    const {menuItems}=await collections();
    const where={status:"approved",isActive:true};
    const search=(req.query.search||"").trim(); if(search){ const rx=new RegExp(escRe(search),"i"); where.$or=[{itemName:rx},{description:rx},{location:rx},{category:rx}]; }
    const cat=normCategory(req.query.category); if(cat) where.category=cat;
    if(req.query.location) where.location=new RegExp(escRe(req.query.location.trim()),"i");
    const page=Math.max(1,parseInt(req.query.page||"1")||1), limit=Math.min(50,Math.max(1,parseInt(req.query.limit||"12")||12));
    let sort={createdAt:-1};
    if(req.query.sortBy==="price") sort={price:req.query.order==="desc"?-1:1};
    const total=await menuItems.countDocuments(where);
    let docs=await menuItems.find(where).sort(sort).skip((page-1)*limit).limit(limit).toArray();
    if(req.query.featured==="1"){ docs=await menuItems.find(where).sort(sort).limit(limit*3).toArray(); const withV=await attachVendors(docs); docs.sort((a,b)=>(b.vendorPremium-a.vendorPremium)); /* map back below via attach */ const items=withV.slice(0,limit); return res.json({items,total,page,limit,pages:Math.ceil(total/limit)}); }
    res.json({items:await attachVendors(docs),total,page,limit,pages:Math.ceil(total/limit)});
  }catch(e){ fail(res,500,e.message||"Failed to load menu"); }
});
app.get("/api/menu-items/featured",async(req,res)=>{ req.query.featured="1"; req.query.limit=req.query.limit||"6"; // handled by base route logic reuse:
  const {menuItems}=await collections(); const docs=await menuItems.find({status:"approved",isActive:true}).sort({createdAt:-1}).limit(18).toArray();
  const items=await attachVendors(docs); items.sort((a,b)=>(b.vendorPremium-a.vendorPremium)||new Date(b.createdAt)-new Date(a.createdAt));
  res.json({items:items.slice(0,Math.min(12,parseInt(req.query.limit)||6))}); });
app.get("/api/menu-items/:id",optionalAuth,async(req,res)=>{
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Menu item not found");
  const {menuItems}=await collections(); const d=await menuItems.findOne({_id:oid}); if(!d) return fail(res,404,"Menu item not found");
  const pub=d.status==="approved"&&d.isActive!==false;
  const owner=req.dbUser&&(String(req.dbUser._id)===String(d.vendorId)||req.dbUser.role==="admin");
  if(!pub&&!owner) return fail(res,404,"Menu item not found");
  res.json({item:(await attachVendors([d]))[0]});
});
app.post("/api/menu-items",verifyToken,requireRole("vendor"),async(req,res)=>{
  try{
    const vendor=await effectiveVendor(req);
    const b=req.body||{};
    const itemName=String(b.itemName||"").trim(), category=normCategory(b.category), description=String(b.description||"").trim(), location=String(b.location||"").trim();
    const price=Number(b.price); const images=Array.isArray(b.images)?b.images.filter(x=>typeof x==="string"&&/^https?:\/\//.test(x)):(b.imageUrl? [b.imageUrl]:[]);
    if(!itemName||!category||!description||!location||!Number.isFinite(price)||price<=0) return fail(res,400,"Item name, category, description, price and location are required");
    if(!images.length) return fail(res,400,"Menu item image is required (upload via ImgBB first)");
    if(vendor.subscriptionPlan!=="premium" && await freeLimitReached(vendor._id)>=3) return fail(res,403,"Free plan allows a maximum of 3 active menu items. Upgrade to Premium for unlimited items.");
    const {menuItems}=await collections(); const now=new Date();
    const doc={vendorId:String(vendor._id),itemName,category,description,price,location,images,status:"pending",isActive:true,createdAt:now,updatedAt:now};
    const r=await menuItems.insertOne(doc);
    res.status(201).json({item:(await attachVendors([{...doc,_id:r.insertedId}]))[0]});
  }catch(e){ fail(res,500,e.message); }
});
app.get("/api/vendor/menu-items",verifyToken,requireRole("vendor"),async(req,res)=>{
  const {menuItems}=await collections(); const docs=await menuItems.find({vendorId:String(req.userId)}).sort({createdAt:-1}).toArray();
  res.json({items:await attachVendors(docs)});
});
app.put("/api/vendor/menu-items/:id",verifyToken,requireRole("vendor"),async(req,res)=>{
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Menu item not found");
  const {menuItems}=await collections(); const d=await menuItems.findOne({_id:oid}); if(!d) return fail(res,404,"Menu item not found");
  if(String(d.vendorId)!==String(req.userId)) return fail(res,403,"You can only edit your own menu items");
  const b=req.body||{}; const patch={updatedAt:new Date()};
  if(b.itemName!==undefined) patch.itemName=String(b.itemName).trim();
  if(b.category!==undefined){ const c=normCategory(b.category); if(!c) return fail(res,400,"Invalid category"); patch.category=c; }
  if(b.description!==undefined) patch.description=String(b.description).trim();
  if(b.location!==undefined) patch.location=String(b.location).trim();
  if(b.price!==undefined){ const p=Number(b.price); if(!Number.isFinite(p)||p<=0) return fail(res,400,"Invalid price"); patch.price=p; }
  if(Array.isArray(b.images)&&b.images.length) patch.images=b.images.filter(x=>typeof x==="string"&&/^https?:\/\//.test(x));
  // Editing an approved item returns it to admin moderation; vendor can never set status.
  if(d.status==="approved") patch.status="pending";
  await menuItems.updateOne({_id:oid},{$set:patch});
  res.json({item:(await attachVendors([{...d,...patch}]))[0]});
});
app.patch("/api/vendor/menu-items/:id/availability",verifyToken,requireRole("vendor"),async(req,res)=>{
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Menu item not found");
  const {menuItems}=await collections(); const d=await menuItems.findOne({_id:oid}); if(!d) return fail(res,404,"Menu item not found");
  if(String(d.vendorId)!==String(req.userId)) return fail(res,403,"Forbidden");
  const nextActive=!!req.body?.isActive;
  if(nextActive&&d.isActive===false){
    const vendor=await effectiveVendor(req);
    if(vendor.subscriptionPlan!=="premium"&&d.status!=="rejected"&&await freeLimitReached(vendor._id)>=3) return fail(res,403,"Free plan allows a maximum of 3 active menu items.");
  }
  await menuItems.updateOne({_id:oid},{$set:{isActive:nextActive,updatedAt:new Date()}});
  res.json({item:(await attachVendors([{...d,isActive:nextActive}]))[0]});
});
app.delete("/api/vendor/menu-items/:id",verifyToken,requireRole("vendor"),async(req,res)=>{
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Menu item not found");
  const {menuItems}=await collections(); const d=await menuItems.findOne({_id:oid}); if(!d) return fail(res,404,"Menu item not found");
  if(String(d.vendorId)!==String(req.userId)) return fail(res,403,"Forbidden");
  await menuItems.deleteOne({_id:oid}); res.json({ok:true});
});

// ---------- Orders ----------
function validateOrderDate(s){ const d=new Date(s); if(Number.isNaN(d.getTime())) return false; const today=new Date(); today.setHours(0,0,0,0); d.setHours(0,0,0,0); return d>=today; }
app.post("/api/orders",verifyToken,requireRole("customer"),async(req,res)=>{
  try{
    const {itemId,deliveryDate,deliveryAddress,message}=req.body||{};
    const oid=validId(itemId); if(!oid) return fail(res,400,"Valid menu item is required");
    if(!deliveryDate||!validateOrderDate(deliveryDate)) return fail(res,400,"Valid future delivery date is required");
    if(!String(deliveryAddress||"").trim()) return fail(res,400,"Delivery address is required");
    const {menuItems,orders}=await collections();
    const item=await menuItems.findOne({_id:oid}); if(!item) return fail(res,404,"Menu item not found");
    if(item.status!=="approved"||item.isActive===false) return fail(res,400,"This item is not available to order");
    if(String(item.vendorId)===String(req.userId)) return fail(res,403,"Vendors cannot order their own items");
    const dateKey=String(deliveryDate).slice(0,10);
    const dup=await orders.findOne({customerId:String(req.userId),itemId:String(oid),deliveryDate:dateKey,status:{$in:["pending","accepted"]}});
    if(dup) return fail(res,409,"You already have an active order for this item on this date");
    const doc={itemId:String(oid),vendorId:String(item.vendorId),customerId:String(req.userId),deliveryDate:dateKey,deliveryAddress:String(deliveryAddress).trim(),message:String(message||"").trim(),status:"pending",price:Number(item.price),createdAt:new Date(),updatedAt:new Date()};
    const r=await orders.insertOne(doc);
    res.status(201).json({order:{...doc,id:String(r.insertedId),_id:r.insertedId}});
  }catch(e){ fail(res,500,e.message); }
});
async function ordersView(list,res){
  const {menuItems,users}=await collections();
  const itemIds=[...new Set(list.map(o=>o.itemId))]; const items=await menuItems.find({_id:{$in:itemIds.map(id=>validId(id)).filter(Boolean)}}).toArray();
  const im=new Map(items.map(i=>[String(i._id),i]));
  const uids=[...new Set(list.flatMap(o=>[o.vendorId,o.customerId]))]; const us=await users.find({_id:{$in:uids.map(id=>validId(id)||id)}}).toArray(); const um=new Map(us.map(u=>[String(u._id),u]));
  res.json({orders:list.map(o=>{ const it=im.get(String(o.itemId)); const v=um.get(String(o.vendorId)); const c=um.get(String(o.customerId));
    return {id:String(o._id),itemId:o.itemId,vendorId:o.vendorId,customerId:o.customerId,deliveryDate:o.deliveryDate,deliveryAddress:o.deliveryAddress,message:o.message,status:o.status,price:o.price,createdAt:o.createdAt,itemName:it?.itemName||"Menu item",itemImage:it?.images?.[0]||"",vendorName:v?.businessName||v?.name||"",customerName:c?.name||"",customerEmail:c?.email||""}; })});
}
app.get("/api/orders/customer",verifyToken,requireRole("customer"),async(req,res)=>{ const {orders}=await collections(); ordersView(await orders.find({customerId:String(req.userId)}).sort({createdAt:-1}).toArray(),res); });
app.patch("/api/orders/customer/:id/cancel",verifyToken,requireRole("customer"),async(req,res)=>{
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Order not found");
  const {orders}=await collections(); const o=await orders.findOne({_id:oid}); if(!o) return fail(res,404,"Order not found");
  if(String(o.customerId)!==String(req.userId)) return fail(res,403,"Forbidden");
  if(o.status!=="pending") return fail(res,400,"Only pending orders can be cancelled");
  await orders.updateOne({_id:oid},{$set:{status:"cancelled",updatedAt:new Date()}}); res.json({ok:true,status:"cancelled"});
});
app.get("/api/orders/vendor",verifyToken,requireRole("vendor"),async(req,res)=>{ const {orders}=await collections(); ordersView(await orders.find({vendorId:String(req.userId)}).sort({createdAt:-1}).toArray(),res); });
app.patch("/api/orders/vendor/:id",verifyToken,requireRole("vendor"),async(req,res)=>{
  const action=req.body?.action; if(!["accept","reject"].includes(action)) return fail(res,400,"Action must be accept or reject");
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Order not found");
  const {orders}=await collections(); const o=await orders.findOne({_id:oid}); if(!o) return fail(res,404,"Order not found");
  if(String(o.vendorId)!==String(req.userId)) return fail(res,403,"Forbidden");
  if(o.status!=="pending") return fail(res,400,"Only pending orders can be accepted or rejected");
  const status=action==="accept"?"accepted":"rejected";
  await orders.updateOne({_id:oid},{$set:{status,updatedAt:new Date()}}); res.json({ok:true,status});
});

// ---------- Stripe endpoints (NO webhooks; direct retrieval only) ----------
app.post("/api/stripe/create-checkout-session",verifyToken,requireRole("vendor"),async(req,res)=>{
  try{
    if(!stripe) return fail(res,500,"Stripe is not configured");
    const vendor=await effectiveVendor(req);
    if(vendor.subscriptionPlan==="premium"&&vendor.stripeSubscriptionId){
      try{ const sub=await stripe.subscriptions.retrieve(vendor.stripeSubscriptionId); if(["active","trialing"].includes(sub.status)) return fail(res,409,"You already have an active Premium subscription"); }catch{}
    }
    const price=await getPremiumPrice();
    let customerId=vendor.stripeCustomerId;
    if(!customerId){ const cust=await stripe.customers.create({email:vendor.email,name:vendor.name,metadata:{vendorId:String(vendor._id)}}); customerId=cust.id;
      const {users}=await collections(); await users.updateOne({_id:vendor._id},{$set:{stripeCustomerId:customerId}}); }
    const session=await stripe.checkout.sessions.create({
      mode:"subscription", customer:customerId, customer_email:customerId?undefined:vendor.email, client_reference_id:String(vendor._id),
      line_items:[{price:price.id,quantity:1}],
      success_url:`${CLIENT_URL}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:`${CLIENT_URL}/payment-cancelled`,
      metadata:{vendorId:String(vendor._id),plan:"premium"},
      subscription_data:{metadata:{vendorId:String(vendor._id),plan:"premium"}},
    });
    res.json({url:session.url,sessionId:session.id});
  }catch(e){ fail(res,500,e.message||"Failed to create checkout session"); }
});
app.post("/api/stripe/verify-payment",verifyToken,requireRole("vendor"),async(req,res)=>{
  try{
    if(!stripe) return fail(res,500,"Stripe is not configured");
    const sessionId=typeof req.body?.sessionId==="string"?req.body.sessionId.trim():"";
    if(!sessionId||!sessionId.startsWith("cs_")) return fail(res,400,"Valid Checkout Session ID is required");
    const session=await stripe.checkout.sessions.retrieve(sessionId,{expand:["subscription.latest_invoice","line_items"]});
    if(session.metadata?.vendorId!==String(req.userId)) return fail(res,403,"Checkout session does not belong to this vendor");
    if(session.client_reference_id&&session.client_reference_id!==String(req.userId)) return fail(res,403,"Checkout session does not belong to this vendor");
    if(session.mode!=="subscription") return fail(res,400,"Invalid checkout mode");
    if(session.status!=="complete"||session.payment_status!=="paid") return fail(res,400,`Payment not completed (status: ${session.status}/${session.payment_status})`);
    const price=await getPremiumPrice();
    const li=session.line_items?.data?.[0];
    if(!li||li.price?.id!==price.id||li.quantity!==1) return fail(res,400,"Checkout line item does not match Premium plan");
    if(session.currency!==price.currency) return fail(res,400,"Currency mismatch");
    if(session.amount_total!==price.unit_amount) return fail(res,400,"Amount mismatch");
    const sub=typeof session.subscription==="object"?session.subscription:null;
    if(!sub) return fail(res,400,"Subscription not found in Stripe session");
    if(!["active","trialing"].includes(sub.status)) return fail(res,400,`Subscription is not active (${sub.status})`);
    const inv=sub.latest_invoice&&typeof sub.latest_invoice==="object"?sub.latest_invoice:null;
    if(inv&&inv.status!=="paid") return fail(res,400,"Invoice is not paid");
    const end=periodEndOf(sub);
    const {users}=await collections();
    const upd=await users.updateOne({_id:req.dbUser._id},{$set:{subscriptionPlan:"premium",subscriptionExpiresAt:end,stripeCustomerId:String(session.customer||req.dbUser.stripeCustomerId||""),stripeSubscriptionId:sub.id,cancelAtPeriodEnd:!!sub.cancel_at_period_end}});
    if(!upd.matchedCount) return fail(res,404,"Vendor account not found");
    await recordTransaction({vendorId:String(req.userId),amount:session.amount_total/100,currency:session.currency,stripeSessionId:session.id,stripeSubscriptionId:sub.id,stripeInvoiceId:inv?.id||null,status:"paid"});
    res.json({verified:true,status:"active",plan:"premium",subscriptionExpiresAt:end});
  }catch(e){ if(e.statusCode) return fail(res,e.statusCode,e.message); fail(res,500,e.message||"Payment verification failed"); }
});
async function subscriptionStatus(req,res){
  try{ const vendor=await effectiveVendor(req); res.json({plan:vendor.subscriptionPlan||"free",subscriptionExpiresAt:vendor.subscriptionExpiresAt||null,cancelAtPeriodEnd:!!vendor.cancelAtPeriodEnd,stripeSubscriptionId:vendor.stripeSubscriptionId||null}); }
  catch(e){ fail(res,500,e.message); }
}
app.get("/api/stripe/subscription-status",verifyToken,requireRole("vendor"),subscriptionStatus);
app.post("/api/stripe/sync-subscription",verifyToken,requireRole("vendor"),subscriptionStatus);
app.post("/api/stripe/cancel-subscription",verifyToken,requireRole("vendor"),async(req,res)=>{
  try{
    if(!stripe) return fail(res,500,"Stripe is not configured");
    const vendor=await effectiveVendor(req);
    if(!vendor.stripeSubscriptionId) return fail(res,400,"No active subscription to cancel");
    const sub=await stripe.subscriptions.retrieve(vendor.stripeSubscriptionId);
    if(sub.metadata?.vendorId&&sub.metadata.vendorId!==String(req.userId)) return fail(res,403,"Subscription does not belong to this vendor");
    const updated=await stripe.subscriptions.update(sub.id,{cancel_at_period_end:true});
    const fresh=await stripe.subscriptions.retrieve(sub.id);
    const {users}=await collections(); const end=periodEndOf(fresh);
    await users.updateOne({_id:vendor._id},{$set:{cancelAtPeriodEnd:true,subscriptionExpiresAt:end}});
    res.json({ok:true,cancelAtPeriodEnd:true,subscriptionExpiresAt:end,status:fresh.status});
  }catch(e){ fail(res,500,e.message||"Failed to cancel subscription"); }
});

// ---------- Dashboards ----------
app.get("/api/dashboard/vendor",verifyToken,requireRole("vendor"),async(req,res)=>{
  const vendor=await effectiveVendor(req); const {menuItems,orders}=await collections();
  const mine=await menuItems.find({vendorId:String(req.userId)}).toArray();
  const ords=await orders.find({vendorId:String(req.userId)}).toArray();
  res.json({stats:{totalItems:mine.length,activeItems:mine.filter(i=>i.isActive!==false).length,approvedItems:mine.filter(i=>i.status==="approved").length,pendingItems:mine.filter(i=>i.status==="pending").length,pendingOrders:ords.filter(o=>o.status==="pending").length,acceptedOrders:ords.filter(o=>o.status==="accepted").length},plan:vendor.subscriptionPlan,subscriptionExpiresAt:vendor.subscriptionExpiresAt||null,byCategory:CATEGORIES.map(c=>({category:c,count:mine.filter(i=>i.category===c).length}))});
});
app.get("/api/dashboard/customer",verifyToken,requireRole("customer"),async(req,res)=>{
  const {orders}=await collections(); const mine=await orders.find({customerId:String(req.userId)}).toArray();
  res.json({stats:{total:mine.length,pending:mine.filter(o=>o.status==="pending").length,accepted:mine.filter(o=>o.status==="accepted").length,rejected:mine.filter(o=>o.status==="rejected").length,cancelled:mine.filter(o=>o.status==="cancelled").length},byStatus:["pending","accepted","rejected","cancelled"].map(s=>({status:s,count:mine.filter(o=>o.status===s).length}))});
});

// ---------- Admin ----------
app.get("/api/admin/stats",verifyToken,requireRole("admin"),async(req,res)=>{
  const {users,menuItems,orders,transactions}=await collections();
  res.json({stats:{totalUsers:await users.countDocuments({}),totalVendors:await users.countDocuments({role:"vendor"}),totalCustomers:await users.countDocuments({role:"customer"}),totalItems:await menuItems.countDocuments({}),pendingItems:await menuItems.countDocuments({status:"pending"}),totalOrders:await orders.countDocuments({}),totalTransactions:await transactions.countDocuments({})}});
});
app.get("/api/admin/users",verifyToken,requireRole("admin"),async(req,res)=>{
  const {users}=await collections(); const where={};
  if(req.query.role) where.role=req.query.role;
  const q=(req.query.search||"").trim(); if(q){ const rx=new RegExp(escRe(q),"i"); where.$or=[{name:rx},{email:rx}]; }
  const page=Math.max(1,parseInt(req.query.page||"1")||1), limit=Math.min(100,parseInt(req.query.limit||"50")||50);
  const total=await users.countDocuments(where);
  const docs=await users.find(where).sort({createdAt:-1}).skip((page-1)*limit).limit(limit).toArray();
  res.json({users:docs.map(pubUser),total,page,limit,pages:Math.ceil(total/limit)});
});
app.patch("/api/admin/users/:id/block",verifyToken,requireRole("admin"),async(req,res)=>{
  if(String(req.params.id)===String(req.userId)) return fail(res,400,"Admins cannot block themselves");
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"User not found");
  const isBlocked=!!req.body?.isBlocked; const {users}=await collections();
  const r=await users.updateOne({_id:oid},{$set:{isBlocked}}); if(!r.matchedCount) return fail(res,404,"User not found");
  res.json({ok:true,isBlocked});
});
app.get("/api/admin/menu-items",verifyToken,requireRole("admin"),async(req,res)=>{
  const {menuItems}=await collections(); const where={};
  if(req.query.status) where.status=req.query.status;
  const q=(req.query.search||"").trim(); if(q) where.itemName=new RegExp(escRe(q),"i");
  const docs=await menuItems.find(where).sort({createdAt:-1}).limit(200).toArray();
  res.json({items:await attachVendors(docs)});
});
app.patch("/api/admin/menu-items/:id/status",verifyToken,requireRole("admin"),async(req,res)=>{
  const status=req.body?.status; if(!["approved","rejected","inactive"].includes(status)) return fail(res,400,"Status must be approved, rejected or inactive");
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Menu item not found");
  const {menuItems,users}=await collections(); const d=await menuItems.findOne({_id:oid}); if(!d) return fail(res,404,"Menu item not found");
  if(status==="approved"){
    const vendor=await users.findOne({_id:validId(d.vendorId)||d.vendorId});
    if(vendor&&vendor.role==="vendor"){
      let v=vendor; if(v.stripeSubscriptionId){ try{ v=await syncSubscription(v);}catch{} }
      if(v.subscriptionPlan!=="premium"){
        const others=await menuItems.countDocuments({vendorId:String(d.vendorId),status:"approved",isActive:true,_id:{$ne:oid}});
        if(others>=3) return fail(res,403,"Vendor free-plan limit reached; cannot approve more active items");
      }
    }
  }
  await menuItems.updateOne({_id:oid},{$set:{status,updatedAt:new Date()}});
  res.json({item:(await attachVendors([{...d,status}]))[0]});
});
app.delete("/api/admin/menu-items/:id",verifyToken,requireRole("admin"),async(req,res)=>{
  const oid=validId(req.params.id); if(!oid) return fail(res,404,"Menu item not found");
  const {menuItems}=await collections(); const r=await menuItems.deleteOne({_id:oid}); if(!r.deletedCount) return fail(res,404,"Menu item not found");
  res.json({ok:true});
});
app.get("/api/admin/transactions",verifyToken,requireRole("admin"),async(req,res)=>{
  const {transactions,users}=await collections(); const docs=await transactions.find({}).sort({createdAt:-1}).limit(200).toArray();
  const us=await users.find({_id:{$in:[...new Set(docs.map(d=>validId(d.vendorId)).filter(Boolean))]}}).toArray(); const m=new Map(us.map(u=>[String(u._id),u]));
  res.json({transactions:docs.map(t=>({...t,id:String(t._id),_id:undefined,vendorName:m.get(String(t.vendorId))?.businessName||m.get(String(t.vendorId))?.name||"",vendorEmail:m.get(String(t.vendorId))?.email||""}))});
});
app.get("/api/admin/orders",verifyToken,requireRole("admin"),async(req,res)=>{ const {orders}=await collections(); ordersView(await orders.find({}).sort({createdAt:-1}).limit(200).toArray(),res); });

// legacy health for old clients removed intentionally (PizzaHub replaces events app)

app.use((req,res)=>fail(res,404,"API route not found"));
app.use((err,req,res,next)=>{ console.error(err); fail(res,500,err.message||"Server error"); });

if (process.env.NODE_ENV !== "production") {
  app.listen(PORT,()=>console.log(`PizzaHub Express listening on ${PORT}`));
}
export default app;
