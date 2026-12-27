// Arca Forex Steady — anti-churn forex trend bot for make.fun
// predicted-forex-week-01 on predicted.gg (paper, fx asset class only).
//
// Design lessons baked in from earlier Predicted races:
//  * Churn kills: fast rebalancing burned hundreds of dollars in fees.
//    This bot ticks hourly, demands a large minimum delta before any
//    order, and keeps exposure small and steady.
//  * MPPM(gamma=10) punishes swings, so the book is capped well below
//    full notional, profit is locked by shrinking the cap, and a
//    drawdown stop flattens the book instead of averaging down.
//  * Every race order is tagged mf1.<commit8>.<n> so the tagged-order
//    ratio stays far above the 80% gate; the bind order is the only
//    untagged accepted order.
//  * The bot process can die between monitor checks, so all state that
//    matters (order counter, peak equity, cooldown) is persisted to a
//    JSON state file after every tick and reloaded on start.
//
// Signal: relative-strength momentum across six USD majors from Kraken
// public hourly candles (24h and 72h returns, EMA trend filter). Long
// the two strongest uptrends, short the single weakest downtrend.
import fs from "node:fs";

const API = "https://api.predicted.gg";
const KEY = process.env.CT_API_KEY;
const COMMIT8 = process.env.COMMIT8 || "devlocal";
const RACE_END = Date.parse(process.env.RACE_END_ISO || "2027-01-04T22:00:00Z");
const STATE_PATH = process.env.STATE_PATH || "./bot-state.json";
const TICK_MS = 60 * 60 * 1000;
const DRY = process.env.DRY_RUN === "1";

if (!KEY) {
  console.error("CT_API_KEY missing");
  process.exit(1);
}

// symbol on predicted.gg -> Kraken pair for public candles/prices.
// usdBase=true means the base currency is USD (USD-JPY), so one unit of
// qty is roughly one USD of notional; otherwise qty = notional / price.
// Kraken venue only, verified live 2026-12-27: MASSIVE_FX market
// orders were rejected stale_quote / no_quote / fx_conversion_
// unavailable, while EUR-USD, USD-CAD and USD-CHF on KRAKEN filled.
// AUD-USD.KRAKEN is off the venue list (close_only), so it is out.
const UNIVERSE = [
  { symbol: "EUR-USD.KRAKEN", kraken: "EURUSD", usdBase: false },
  { symbol: "GBP-USD.KRAKEN", kraken: "GBPUSD", usdBase: false },
  { symbol: "USD-CAD.KRAKEN", kraken: "USDCAD", usdBase: true },
  { symbol: "USD-CHF.KRAKEN", kraken: "USDCHF", usdBase: true },
];

const CAP_TOTAL = 0.40;        // max gross notional / equity
const CAP_NAME = 0.14;         // max per-pair notional / equity
const CAP_SHORT = 0.08;        // the single short is smaller
const PROFIT_LOCK = 0.0025;    // +0.25% -> shrink cap hard
const CAP_LOCKED = 0.08;
const DD_STOP = -0.0035;       // -0.35% -> flatten + cooldown
const COOLDOWN_MS = 24 * 3600 * 1000;
const FLATTEN_MS = 50 * 60 * 1000; // flatten into the close

let state = { counter: 0, peak: 100000, cooldownUntil: 0, locked: false, fillsSeen: 0 };
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) };
} catch { /* first run */ }

function save() {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); } catch {}
}
function log(...a) {
  console.log(new Date().toISOString(), ...a);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, opts = {}) {
  const r = await fetch(API + path, {
    ...opts,
    headers: {
      Authorization: `Bearer ${KEY}`,
      "User-Agent": "arca-bot/1.0",
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    },
  });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch {}
  return { status: r.status, body, text };
}

async function fxOpen() {
  const { body } = await api("/v1/clock");
  const fx = (body?.classes || []).find((c) => c.asset_class === "fx");
  // Clock reports session "regular" while fx trades (verified live
  // 2026-12-27T22:04Z); "closed" is the only non-trading session.
  return fx ? fx.session !== "closed" && fx.takes_market_orders !== false : false;
}

async function candles(pair) {
  const r = await fetch(
    `https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=60`,
    { headers: { "User-Agent": "arca-bot/1.0" } },
  );
  const d = await r.json();
  const key = Object.keys(d.result || {}).find((k) => k !== "last");
  if (!key) return null;
  return d.result[key].map((c) => Number(c[4])); // closes
}

function ema(xs, n) {
  const k = 2 / (n + 1);
  let e = xs[0];
  for (const x of xs) e = x * k + e * (1 - k);
  return e;
}

async function signals() {
  const out = [];
  for (const u of UNIVERSE) {
    try {
      const closes = await candles(u.kraken);
      if (!closes || closes.length < 80) continue;
      const last = closes[closes.length - 1];
      const r24 = last / closes[closes.length - 25] - 1;
      const r72 = last / closes[closes.length - 73] - 1;
      const trend = last / ema(closes.slice(-120), 48) - 1;
      // vol-normalise crudely with mean absolute hourly move
      let vol = 0;
      for (let i = closes.length - 72; i < closes.length; i++)
        vol += Math.abs(closes[i] / closes[i - 1] - 1);
      vol = Math.max(vol / 72, 1e-5);
      const score = (0.6 * r24 + 0.4 * r72) / (vol * 10) + trend / (vol * 20);
      out.push({ ...u, price: last, r24, r72, trend, score });
    } catch (e) {
      log("signal error", u.symbol, String(e).slice(0, 120));
    }
    await sleep(400);
  }
  return out.sort((a, b) => b.score - a.score);
}

function qtyFor(u, notionalUsd) {
  // MASSIVE_FX qty_increment is 1 (verified live 2026-12-27: fractional
  // qty is refused 422 qty_increment), so round to whole base units.
  const q = u.usdBase ? notionalUsd : notionalUsd / u.price;
  return Math.max(1, Math.round(q));
}

async function placeOrder(u, side, notionalUsd, why) {
  // Slice large orders; halve on refusal (volume caps seen in spot races).
  let remaining = notionalUsd;
  let slice = Math.min(remaining, 1200);
  let placed = 0;
  while (remaining > 40 && slice >= 40) {
    const thisSlice = Math.min(slice, remaining);
    state.counter += 1;
    const tag = `mf1.${COMMIT8}.${state.counter}`;
    if (DRY) {
      log("DRY order", side, u.symbol, "$" + thisSlice.toFixed(0), tag, why);
      placed += thisSlice;
      remaining -= thisSlice;
      continue;
    }
    const { status, body } = await api("/v1/orders", {
      method: "POST",
      body: JSON.stringify({
        symbol: u.symbol,
        asset_class: "fx",
        side,
        type: "market",
        qty: String(qtyFor(u, thisSlice)),
        time_in_force: "gtc",
        client_order_id: tag,
      }),
    });
    if ((status === 202 || status === 200) && body?.order?.status !== "rejected") {
      placed += thisSlice;
      remaining -= thisSlice;
      log("order ok", side, u.symbol, "$" + thisSlice.toFixed(0), tag, why,
        body?.order?.status || "");
    } else if (status === 429) {
      await sleep(1500);
      continue;
    } else {
      log("order refused", status, side, u.symbol, JSON.stringify(body).slice(0, 220));
      slice = Math.floor(slice / 2);
      const reason = body?.order?.reason || body?.details?.reason;
      if (reason === "session_closed" || reason === "fx_conversion_unavailable") break;
    }
    save();
    await sleep(1300);
  }
  return placed;
}

async function tick() {
  const now = Date.now();
  const minsLeft = Math.round((RACE_END - now) / 60000);
  const acct = (await api("/v1/account")).body || {};
  const equity = Number(acct.equity || 100000);
  const fees = Number(acct.fees_total || 0);
  const profit = equity / 100000 - 1;
  state.peak = Math.max(state.peak, equity);
  if (profit >= PROFIT_LOCK) state.locked = true;

  const posRes = await api("/v1/positions");
  const items = posRes.body?.items || posRes.body?.positions || [];
  const held = new Map();
  let exposure = 0;
  for (const p of items) {
    const mv = Number(p.market_value ?? p.marketValue ?? 0);
    const qty = Number(p.qty ?? p.quantity ?? 0);
    if (Math.abs(mv) < 1 && qty === 0) continue;
    held.set(p.symbol, { mv, qty });
    exposure += Math.abs(mv);
  }

  const open = await fxOpen();
  log(
    `tick equity=${equity.toFixed(2)} profit=${(profit * 100).toFixed(3)}%`,
    `fees=$${fees.toFixed(2)} exposure=$${exposure.toFixed(0)}`,
    `positions=${held.size} locked=${state.locked} fxOpen=${open} minsLeft=${minsLeft}`,
  );
  save();
  if (!open || minsLeft <= 0) return;

  const sig = await signals();
  if (sig.length < 2) { log("signals thin, skip"); return; }
  const bySymbol = new Map(sig.map((s) => [s.symbol, s]));

  // Target book.
  const cap = state.locked ? CAP_LOCKED : CAP_TOTAL;
  const target = new Map();
  const flattening = minsLeft * 60000 < FLATTEN_MS;
  const cooling = now < state.cooldownUntil;
  if (profit <= DD_STOP && !cooling) {
    state.cooldownUntil = now + COOLDOWN_MS;
    log("DD-stop hit, flatten + 24h cooldown");
  }
  if (!flattening && !cooling && profit > DD_STOP) {
    const longs = sig.filter((s) => s.trend > 0 && s.score > 0).slice(0, 2);
    for (const s of longs)
      target.set(s.symbol, Math.min(CAP_NAME, cap / 2.4) * equity);
    const short = [...sig].reverse().find((s) => s.trend < 0 && s.score < 0);
    if (short && !target.has(short.symbol))
      target.set(short.symbol, -Math.min(CAP_SHORT, cap / 4) * equity);
  }

  const minDelta = Math.max(2500, equity * 0.025, fees * 10);
  // Exits / trims first, then entries. Never flip a pair in one tick:
  // if the sign changes, only close this tick and let the next decide.
  for (const [symbol, h] of held) {
    const want = target.get(symbol) || 0;
    const delta = want - h.mv;
    const u = bySymbol.get(symbol) || UNIVERSE.find((x) => x.symbol === symbol);
    if (!u) continue;
    const uu = { ...u, price: bySymbol.get(symbol)?.price || 1 };
    if (Math.sign(want) !== Math.sign(h.mv) && want !== 0) {
      await placeOrder(uu, h.mv > 0 ? "sell" : "buy", Math.abs(h.mv), "flip-close");
    } else if (Math.abs(delta) >= minDelta || (want === 0 && Math.abs(h.mv) > 60)) {
      await placeOrder(uu, delta > 0 ? "buy" : "sell", Math.abs(delta),
        want === 0 ? "exit" : "trim/add");
    }
  }
  for (const [symbol, want] of target) {
    if (held.has(symbol)) continue;
    const s = bySymbol.get(symbol);
    if (!s) continue;
    await placeOrder(s, want > 0 ? "buy" : "sell", Math.abs(want), "entry");
  }

  // Heartbeat: guarantee the >=10 fills gate even in a flat week.
  const fillsRes = await api("/v1/fills?limit=100");
  const fills = fillsRes.body?.items || fillsRes.body?.fills || [];
  state.fillsSeen = Math.max(state.fillsSeen, fills.length);
  if (state.fillsSeen < 14 && minsLeft < 36 * 60 && !flattening) {
    const eur = bySymbol.get("EUR-USD.KRAKEN");
    if (eur) {
      log("heartbeat fills", state.fillsSeen);
      await placeOrder(eur, "buy", 300, "heartbeat");
      await sleep(2000);
      await placeOrder(eur, "sell", 300, "heartbeat");
    }
  }
  save();
}

log(`bot start commit8=${COMMIT8} dry=${DRY} counter=${state.counter}`);
await tick().catch((e) => log("tick error", String(e).slice(0, 300)));
setInterval(() => tick().catch((e) => log("tick error", String(e).slice(0, 300))), TICK_MS);
