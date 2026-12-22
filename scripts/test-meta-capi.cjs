// Run: node scripts/test-meta-capi.cjs
// Runs the real TS module with a fake fetch. Nothing is sent to Meta.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const js = ts.transpileModule(read("lib/analytics/metaCapi.ts"), {
  compilerOptions: { module: "commonjs", target: "es2022", esModuleInterop: true },
}).outputText;
const mod = { exports: {} };
new Function("require", "module", "exports", js)(
  (n) => (n === "@/lib/seo" ? { CANONICAL_BASE_URL: "https://www.makemymemory.com" } : require(n)),
  mod, mod.exports);
const { sendMetaPurchase } = mod.exports;
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");

const cookies = { _fbp: "fb.1.1.2" };
const req = {
  headers: new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8", "user-agent": "UA" }),
  cookies: { get: (n) => (cookies[n] ? { value: cookies[n] } : undefined) },
};
const order = {
  orderId: "MMM-1", total: 2374, items: [{ productId: "p1", price: 1187, quantity: 2 }],
  shippingAddress: { fullName: "Asha R Patil", email: " Asha@X.com ", phone: "+91 98765-43210",
    city: "Navi Mumbai", state: "Maharashtra", pincode: "400001" },
};
let sent;
function setup(fetchImpl) {
  sent = [];
  process.env.META_CAPI_TOKEN = "tok";
  process.env.NEXT_PUBLIC_META_PIXEL_ID = "111";
  global.fetch = async (url, init) => { sent.push({ url, init }); return fetchImpl ? fetchImpl() : Response.json({}); };
  console.error = () => {};
}

test("sends one hashed Purchase with the order's value", async () => {
  setup();
  await sendMetaPurchase(req, order, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/111\/events$/);
  assert.ok(!sent[0].url.includes("tok"));
  const e = JSON.parse(sent[0].init.body).data[0];
  assert.equal(e.event_id, "purchase_MMM-1");
  assert.equal(e.custom_data.value, 2374);
  assert.equal(e.custom_data.num_items, 2);
  assert.deepEqual(e.user_data.em, [sha("asha@x.com")]);
  assert.deepEqual(e.user_data.ph, [sha("919876543210")]);
  assert.deepEqual(e.user_data.ln, [sha("patil")]);
  assert.deepEqual(e.user_data.ct, [sha("navimumbai")]);
  assert.equal(e.user_data.client_ip_address, "1.2.3.4");
  assert.equal(e.user_data.fbp, "fb.1.1.2");
  assert.ok(!/asha|98765/i.test(sent[0].init.body));
});
test("sends nothing without consent, token or pixel", async () => {
  setup();
  for (const c of [false, undefined, "true"]) await sendMetaPurchase(req, order, c);
  delete process.env.META_CAPI_TOKEN;
  await sendMetaPurchase(req, order, true);
  setup(); delete process.env.NEXT_PUBLIC_META_PIXEL_ID;
  await sendMetaPurchase(req, order, true);
  assert.equal(sent.length, 0);
});
test("never throws: a throw would refund a paid order", async () => {
  setup(() => { throw new Error("down"); });
  await sendMetaPurchase(req, order, true);
  setup(() => Response.json({ error: { code: 190 } }, { status: 400 }));
  await sendMetaPurchase(req, order, true);
  await sendMetaPurchase(req, {}, true);
  await sendMetaPurchase(undefined, undefined, true);
});
test("browser uses the same event id", () => {
  assert.ok(read("lib/analytics/events.ts").includes("eventID: `purchase_${orderId}`"));
});
