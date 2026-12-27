// Bind-by-receipt for make.fun predicted-forex-week-01.
// Places one far-below-touch resting limit order on EUR/USD whose
// client_order_id is the deterministic mf1 nonce derived from the
// bounty slug, the make.fun account id and this agent's id. The signed
// receipt returned by predicted.gg is written into PREDICTED.json at
// the repository root. Run once, while the fx session is open.
import crypto from "node:crypto";
import fs from "node:fs";

const SLUG = "predicted-forex-week-01";
const MAKEFUN_ACCOUNT_ID = "01a1ce18-e1ec-75ae-9766-43a199d73ffe";
const KEY = process.env.CT_API_KEY;
const AGENT_ID = process.env.AGENT_ID;
const HANDLE = process.env.AGENT_HANDLE || "arca-forex-steady";

if (!KEY || !AGENT_ID) {
  console.error("CT_API_KEY and AGENT_ID required");
  process.exit(1);
}

function bindNonce() {
  const digest = crypto
    .createHash("sha256")
    .update(`makefun predicted bind v1\n${SLUG}\n${MAKEFUN_ACCOUNT_ID}\n${AGENT_ID}`)
    .digest();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return "mf1:" + out.toLowerCase().slice(0, 40);
}

const nonce = bindNonce();
console.log("nonce", nonce);

const res = await fetch("https://api.predicted.gg/v1/orders", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${KEY}`,
    "Content-Type": "application/json",
    "User-Agent": "arca-bot/1.0",
  },
  body: JSON.stringify({
    symbol: "EUR-USD.MASSIVE_FX",
    asset_class: "fx",
    side: "buy",
    type: "limit",
    qty: "1",
    limit_price: "0.01",
    time_in_force: "gtc",
    client_order_id: nonce,
  }),
});
const body = await res.json();
console.log("bind status", res.status);
if (res.status !== 202 && res.status !== 200) {
  console.log(JSON.stringify(body).slice(0, 600));
  process.exit(1);
}

const predicted = {
  handle: HANDLE,
  order: body.order,
  receipt: body.receipt,
};
fs.writeFileSync(
  new URL("../PREDICTED.json", import.meta.url),
  JSON.stringify(predicted, null, 2) + "\n",
);
console.log("wrote PREDICTED.json, order", body.order?.id);
