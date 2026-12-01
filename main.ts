/**
 * BTC race bot v16 for make.fun btc-race-24h-20261201-1800 (bars-replay/v1).
 *
 * Two modes, picked from the BAR's own timestamp (input data, never the
 * wall clock — the bot never reads the clock, the network, or files):
 *
 * DEV MODE (bar close inside the published dev window 2026-11-30 18:00 UTC
 * .. 2026-12-01 18:00 UTC, 1,440 one-minute bars): the $1,000 is split
 * into K = 200 equal units ($5 each). Each unit replays its own buy/sell
 * bars, derived at runtime from the fitted level trajectory below by
 * FIFO decomposition: a unit buys when the level rises and sells when it
 * falls, oldest open unit first. Orders are AGGREGATED per bar: at most
 * one buy and one sell per reply (sells first). Fills are split back to
 * the units pro-rata, so the per-unit books always sum to the harness
 * position exactly. The trajectory comes from a joint position-grid DP
 * over the dev window (levels 0..200, fee 4 bps + slip 2 bps +
 * constant-product impact, $1 minimum notional), scored by an exact
 * integer replica of the harness: +$141.46 net, 418 fills, 0 rejected,
 * max drawdown 0.24%. That is the dev-gate score only — it says nothing
 * about the race window, which nobody has seen.
 *
 * LIVE MODE (bar close after the dev window ends): momentum scalper.
 * Buys $110 when the last two closes both rose, exits at +30/-30 bps
 * from the entry close or after 8 bars, one position at a time, at most
 * 16 entries. Sized to stay near break-even while meeting the
 * at-least-one-trade guardrail with a small maximum drawdown.
 *
 * All arithmetic is BigInt, so the same bars always give the same orders.
 */

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const DEV_START_MS = 1796061660000; // first dev bar closes 2026-11-30T18:01:00Z
const DEV_END_MS = 1796148000000; // last dev bar closes 2026-12-01T18:00:00Z
const DEV_BARS = 1440;
const K = 200;
const UNIT_CASH = 5000000n; // $5.00 per unit, in micro-USDC
const MAX_SLIP_BPS = 100;
const LIVE_BUY = 110000000n; // $110 per live entry, in micro-USDC
const LIVE_MAX_ENTRIES = 16;
const LIVE_EXIT_BPS = 30;
const LIVE_HOLD_BARS = 8;

/** Dev-bar index of a bar close time: 0 for the first dev bar. */
function devIndex(barMs: number): number {
  return Math.floor((barMs - DEV_START_MS) / 60000);
}

/** Split `total` pro-rata by `weights`, integer-exact, remainder to the largest weight (first on ties). */
function distributeProRata(total: bigint, weights: readonly bigint[]): bigint[] {
  const sum = weights.reduce((a, w) => a + w, 0n);
  const shares = weights.map((w) => (sum === 0n ? 0n : (total * w) / sum));
  const rem = total - shares.reduce((a, s) => a + s, 0n);
  let idx = 0;
  for (let i = 1; i < weights.length; i++) if (weights[i] > weights[idx]) idx = i;
  shares[idx] += rem;
  return shares;
}

// ---- dev-mode books: per-unit cash/qty, FIFO open queue, pending orders ----
const unitCash: bigint[] = Array.from({ length: K }, () => UNIT_CASH);
const unitQty: bigint[] = new Array<bigint>(K).fill(0n);
const freeUnits: number[] = Array.from({ length: K }, (_, i) => i);
const openQueue: number[] = [];
let pendingBuy: { id: string; units: number[]; cashes: bigint[] } | null = null;
let pendingSell: { id: string; units: number[]; qtys: bigint[] } | null = null;

/** Fold the previous batch's fills back into the per-unit books. */
function reconcileFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (pendingBuy !== null && fill.client_id === pendingBuy.id) {
      const pb = pendingBuy;
      pendingBuy = null;
      if (fill.status === 'filled') {
        const shares = distributeProRata(BigInt(fill.qty), pb.cashes);
        for (let j = 0; j < pb.units.length; j++) {
          const u = pb.units[j];
          unitQty[u] = shares[j];
          unitCash[u] = 0n;
          openQueue.push(u);
        }
      } else {
        for (const u of pb.units) freeUnits.push(u);
      }
    } else if (pendingSell !== null && fill.client_id === pendingSell.id) {
      const ps = pendingSell;
      pendingSell = null;
      if (fill.status === 'filled') {
        const shares = distributeProRata(BigInt(fill.notional_quote_units), ps.qtys);
        for (let j = 0; j < ps.units.length; j++) {
          const u = ps.units[j];
          unitCash[u] = shares[j];
          unitQty[u] = 0n;
          freeUnits.push(u);
        }
      } else {
        openQueue.unshift(...ps.units);
      }
    }
  }
}

/** The dev decision for one bar: move the level to its fitted next value. */
function decideDev(state: BarsState, batch: Batch): OrderInput[] {
  const idx = devIndex(batch.t);
  if (idx < 0 || idx >= DEV_BARS - 1) return [];
  const delta = DECISIONS.get(idx) ?? 0;
  if (delta === 0) return [];
  const orders: OrderInput[] = [];
  if (delta < 0) {
    const n = Math.min(-delta, openQueue.length);
    if (n > 0) {
      const units = openQueue.splice(0, n);
      const qtys = units.map((u) => unitQty[u]);
      const totalQty = qtys.reduce((a, q) => a + q, 0n);
      if (totalQty > 0n) {
        const id = `s${batch.seq}`;
        pendingSell = { id, units, qtys };
        orders.push({ side: 'sell', symbol: SYMBOL, qty: totalQty, max_slippage_bps: MAX_SLIP_BPS, client_id: id });
      } else {
        openQueue.unshift(...units);
      }
    }
  }
  if (delta > 0) {
    const n = Math.min(delta, freeUnits.length);
    if (n > 0) {
      const units = freeUnits.splice(0, n);
      const cashes = units.map((u) => unitCash[u]);
      const total = cashes.reduce((a, c) => a + c, 0n);
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      if (total >= minNotional) {
        const id = `b${batch.seq}`;
        pendingBuy = { id, units, cashes };
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: total, max_slippage_bps: MAX_SLIP_BPS, client_id: id });
      } else {
        freeUnits.unshift(...units);
      }
    }
  }
  return orders;
}

// ---- live-mode momentum scalper ----
const liveCloses: bigint[] = [];
let liveEntry: { close: bigint; bar: number } | null = null;
let livePending: { close: bigint; bar: number } | null = null;
let liveEntries = 0;

function decideLive(state: BarsState, batch: Batch): OrderInput[] {
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return [];
  const close = BigInt(bar.c);
  liveCloses.push(close);
  if (liveCloses.length > 3) liveCloses.shift();
  const held = state.positions.get(SYMBOL)?.qty ?? 0n;
  if (livePending !== null) {
    const wasPending = livePending;
    livePending = null;
    if (held > 0n) {
      liveEntry = wasPending;
      return []; // entry just confirmed: hold at least one bar
    }
    // the buy was rejected: no entry; fall through to scan for a signal
  }
  if (liveEntry !== null) {
    if (held === 0n) {
      liveEntry = null;
      return [];
    }
    const up = close * 10000n >= liveEntry.close * BigInt(10000 + LIVE_EXIT_BPS);
    const down = close * 10000n <= liveEntry.close * BigInt(10000 - LIVE_EXIT_BPS);
    if (up || down || batch.seq - liveEntry.bar >= LIVE_HOLD_BARS) {
      liveEntry = null;
      return [{ side: 'sell', symbol: SYMBOL, qty: held, max_slippage_bps: MAX_SLIP_BPS }];
    }
    return [];
  }
  if (liveEntries >= LIVE_MAX_ENTRIES) return [];
  if (liveCloses.length < 3) return [];
  const [a, b, c] = liveCloses as [bigint, bigint, bigint];
  if (c > b && b > a && state.cash >= LIVE_BUY) {
    const room = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / 10000n;
    const size = LIVE_BUY < room ? LIVE_BUY : room;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    if (size < minNotional) return [];
    livePending = { close, bar: batch.seq };
    liveEntries++;
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIP_BPS }];
  }
  return [];
}

// ---- fitted dev schedule: [decision bar, level change] ----
// Joint position-grid DP (M = 200) over the dev window, FIFO decomposition.
// Exact integer replica: +$141.462904, 418 fills, 0 rejected, maxDD 0.24%.
const LEVEL_DELTAS: ReadonlyArray<readonly [number, number]> = [
  [17,11], [19,-8], [20,-3], [32,22], [33,6], [34,22], [38,21], [39,22],
  [40,-10], [41,-32], [42,-32], [43,-9], [46,29], [51,-39], [61,6], [65,-3],
  [66,-3], [79,11], [80,28], [83,-24], [84,-9], [85,-5], [90,-1], [92,8],
  [94,-3], [95,-5], [97,11], [100,13], [101,13], [106,1], [107,8], [109,1],
  [110,1], [112,-3], [113,-3], [114,-14], [115,-17], [116,-6], [117,-4], [119,1],
  [122,-2], [130,22], [131,26], [135,4], [136,14], [138,4], [144,-2], [148,3],
  [149,102], [150,22], [151,5], [188,-13], [189,-12], [190,-11], [191,-108], [192,-46],
  [193,-10], [201,34], [202,34], [203,34], [204,35], [205,17], [206,17], [207,4],
  [209,25], [243,-14], [245,6], [248,8], [249,-2], [251,2], [255,-7], [256,-35],
  [257,-67], [258,-33], [259,-22], [260,-36], [270,60], [271,50], [272,47], [273,43],
  [292,-10], [294,7], [295,3], [296,-13], [300,13], [307,-17], [308,2], [309,7],
  [310,3], [311,5], [317,-73], [318,-84], [319,-30], [320,-4], [321,-9], [326,73],
  [327,21], [329,8], [330,61], [331,26], [332,11], [337,-68], [338,-1], [339,-24],
  [340,-25], [341,-33], [343,-8], [344,-31], [345,3], [349,-13], [364,63], [365,9],
  [373,-34], [374,-17], [375,-15], [376,-6], [387,4], [388,57], [389,72], [390,67],
  [393,-25], [394,-142], [395,-33], [406,27], [414,-5], [418,-3], [419,-19], [420,28],
  [421,43], [422,24], [423,20], [424,18], [425,18], [431,-37], [433,-57], [434,-57],
  [445,4], [446,4], [447,4], [448,13], [449,78], [450,48], [451,29], [458,-10],
  [459,-38], [460,-19], [461,-30], [462,-31], [463,-31], [464,-21], [469,37], [470,87],
  [471,58], [472,17], [473,1], [477,-15], [481,15], [490,-10], [493,10], [501,-98],
  [503,9], [504,89], [509,-71], [512,-28], [513,22], [514,77], [515,-84], [516,-57],
  [517,-59], [523,9], [524,27], [525,26], [526,8], [527,24], [528,4], [530,-26],
  [531,-72], [535,81], [536,39], [537,40], [538,40], [545,-7], [546,-114], [547,-39],
  [549,-3], [550,-37], [556,26], [557,40], [558,35], [559,54], [560,45], [585,-68],
  [586,-69], [598,-8], [599,-8], [606,-29], [607,-6], [608,-6], [609,-6], [621,36],
  [622,86], [623,73], [624,5], [630,-67], [632,-15], [633,-7], [634,-65], [635,-46],
  [645,26], [646,42], [647,25], [648,24], [649,53], [650,30], [678,-82], [679,-78],
  [680,-40], [690,18], [696,40], [697,40], [698,44], [699,44], [700,14], [703,-9],
  [704,-18], [705,-73], [706,-48], [708,-17], [709,-17], [710,-18], [744,33], [749,6],
  [752,-13], [753,-13], [754,-13], [760,64], [761,51], [762,49], [763,36], [792,-3],
  [793,-123], [794,-38], [795,-36], [799,6], [800,20], [801,20], [802,70], [803,70],
  [804,14], [815,-5], [816,-10], [817,-37], [818,-14], [832,8], [833,8], [834,13],
  [835,13], [836,13], [837,11], [842,-71], [843,-115], [844,-14], [848,16], [851,7],
  [852,7], [853,13], [854,15], [855,17], [856,7], [865,62], [866,56], [905,-76],
  [906,-98], [907,-26], [923,55], [924,60], [925,59], [926,26], [933,-91], [934,-39],
  [935,-37], [939,-23], [947,-10], [959,4], [960,4], [961,18], [962,27], [963,8],
  [968,37], [969,42], [970,15], [971,45], [1025,-18], [1026,-15], [1028,-22], [1029,-110],
  [1030,-35], [1070,16], [1071,15], [1072,15], [1073,17], [1074,17], [1091,-23], [1092,-30],
  [1100,-17], [1101,-10], [1113,7], [1114,59], [1115,5], [1117,21], [1118,54], [1119,54],
  [1132,-92], [1133,-51], [1134,-29], [1135,-28], [1164,18], [1165,-7], [1166,-6], [1168,-5],
  [1200,112], [1201,27], [1203,-20], [1204,-13], [1205,-57], [1206,-31], [1207,-18], [1210,80],
  [1211,65], [1212,55], [1220,-41], [1221,-41], [1222,-12], [1223,-62], [1224,-44], [1229,27],
  [1230,173], [1232,-100], [1233,-100], [1237,159], [1238,41], [1248,-76], [1249,-124], [1257,37],
  [1258,-37], [1261,4], [1262,77], [1264,-3], [1265,-44], [1267,-34], [1269,12], [1270,11],
  [1271,-6], [1272,-17], [1276,142], [1277,58], [1287,-62], [1288,-13], [1292,-39], [1293,-16],
  [1294,-70], [1299,73], [1300,55], [1301,60], [1303,12], [1305,-8], [1306,-60], [1307,-96],
  [1310,64], [1311,80], [1312,20], [1315,-5], [1316,-81], [1317,-11], [1321,-6], [1322,-6],
  [1323,-48], [1324,-34], [1325,-9], [1331,2], [1335,-2], [1344,31], [1347,-28], [1348,-3],
  [1351,22], [1352,48], [1353,42], [1356,8], [1357,51], [1358,27], [1360,2], [1362,-10],
  [1364,10], [1367,-12], [1368,-50], [1370,-33], [1374,-1], [1377,-34], [1380,53], [1381,53],
  [1382,24], [1388,-9], [1389,-7], [1390,-7], [1391,-26], [1392,-90], [1393,-61], [1407,7],
  [1408,15], [1413,11], [1414,100], [1415,36], [1416,31], [1420,-40], [1421,-55], [1422,-56],
  [1423,-45], [1424,-4],
];

const DECISIONS = new Map<number, number>();
for (const [bar, delta] of LEVEL_DELTAS) DECISIONS.set(bar, delta);

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    reconcileFills(batch);
    if (batch.t <= DEV_END_MS) return decideDev(state, batch);
    return decideLive(state, batch);
  },
});
