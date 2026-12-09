// BTC Ledger bot: slow trend-following on alt/BTC ratios (ETH, SOL, RAY), one position at a time.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in on stdin, exactly one JSON decision
// line out on stdout, flushed per line, nothing after the last answer, exit when stdin closes.
// Prices are integer strings in pBTC per whole unit. Orders fill at the next candle's open with a
// 0.3% fee; the bot simulates that ledger itself with exact BigInt arithmetic (cash and quantities
// in 10^-12 units), because the harness never reports portfolio state.
//
// Strategy summary (see STRATEGY.md): 32-step (8h) log-momentum ranked by a volatility-normalised
// t-statistic across the three assets; enter only the strongest asset when the trend is clear
// (t > 1.4, momentum > 1%, fast EMA above slow EMA), sized 60-90% of holdings by signal strength.
// Exit the whole position on a 1.5% trailing drop from the post-entry peak close, momentum turning
// below -0.6%, price closing 0.8% under the slow EMA, or a 5% equity drawdown from peak. A
// 24-step cooldown follows every exit. If no trade has filled by step 200, buy 20% of the
// lowest-volatility asset and sell it on its next line, so the one-trade minimum is met at a
// round-trip cost of about 0.12% of equity. Deterministic: no randomness, no network, no clock.

const STEP_MS = 15 * 60_000;
const SCALE = 1_000_000_000_000n;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;

const WARM = 36; // closes needed before any signal (9h)
const MOM_L = 32; // momentum lookback, steps (8h)
const EMA_F = 8;
const EMA_S = 24;
const T_ENTER = 1.4;
const MOM_MIN = 0.01;
const T_SCALE = 1.5;
const SIZE_MIN = 60;
const SIZE_MAX = 90;
const TRAIL = 0.015;
const EXIT_MOM = -0.006;
const EMA_EXIT = 0.008;
const EQDD_EXIT = 0.05;
const COOLDOWN = 24;
const FALLBACK_STEP = 200;
const LAST_ENTRY_STEP = 272; // no new trend entry in the final 4 hours: too late to earn back fees and drawdown

const ASSETS = ["ETH", "SOL", "RAY"];
const HOLD = { action: "hold" } as const;

interface Pending {
  asset: string;
  side: "buy" | "sell";
  pct: number;
  t: number;
  equity: bigint; // total holdings E at decision time
  latestClose: bigint; // asset close at decision time (sell sizing)
  spend: bigint; // buy spend reserved
}

interface Signal {
  mom: number;
  vol: number;
  t: number;
  emaF: number;
  emaS: number;
}

let cash: bigint = SCALE; // 1 BTC in pBTC
const qty = new Map<string, bigint>();
const latestClose = new Map<string, bigint>();
const logHist = new Map<string, number[]>();
const emaF = new Map<string, number>();
const emaS = new Map<string, number>();
let pending: Pending[] = [];
let held: string | null = null;
let entryPeak = 0;
let cooldownUntilStep = -1;
let trades = 0;
let firstT: number | null = null;
let equityPeak = 1.0;
let fallbackStage = 0; // 0 not started, 1 buy sent, 2 done
let fallbackAsset: string | null = null;

function equity(): bigint {
  let e = cash;
  for (const a of ASSETS) {
    const q = qty.get(a) ?? 0n;
    const c = latestClose.get(a);
    if (q > 0n && c !== undefined) e += (q * c) / SCALE;
  }
  return e;
}

function signal(asset: string): Signal | null {
  const h = logHist.get(asset);
  if (h === undefined || h.length < WARM) return null;
  const mom = h[h.length - 1] - h[h.length - 1 - MOM_L];
  const start = Math.max(1, h.length - 32);
  const rets: number[] = [];
  for (let i = start; i < h.length; i++) rets.push(h[i] - h[i - 1]);
  let vol = 0.003;
  if (rets.length > 2) {
    const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
    vol = Math.sqrt(rets.reduce((s, x) => s + (x - mean) * (x - mean), 0) / rets.length);
  }
  vol = Math.max(vol, 0.0008);
  return {
    mom,
    vol,
    t: mom / (vol * Math.sqrt(MOM_L)),
    emaF: emaF.get(asset) ?? Math.exp(h[h.length - 1]),
    emaS: emaS.get(asset) ?? Math.exp(h[h.length - 1]),
  };
}

function recentVol(asset: string): number | null {
  const h = logHist.get(asset);
  if (h === undefined || h.length <= 10) return null;
  const start = Math.max(1, h.length - 32);
  const rets: number[] = [];
  for (let i = start; i < h.length; i++) rets.push(h[i] - h[i - 1]);
  if (rets.length <= 2) return null;
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  return Math.sqrt(rets.reduce((s, x) => s + (x - mean) * (x - mean), 0) / rets.length);
}

// Settle pending orders for this asset against this candle: an order decided on the previous
// step fills at this open; an older one was rejected (no candle at the next step) and is dropped.
function settle(asset: string, t: number, open: bigint): void {
  const keep: Pending[] = [];
  for (const p of pending) {
    if (p.asset !== asset) {
      keep.push(p);
      continue;
    }
    if (t !== p.t + STEP_MS) {
      // Rejected: undo the intent so the strategy can act again.
      if (p.side === "buy" && held === asset && (qty.get(asset) ?? 0n) === 0n) held = null;
      if (fallbackStage === 1 && fallbackAsset === asset && p.side === "buy") fallbackStage = 0;
      continue;
    }
    if (p.side === "buy") {
      const spend = p.spend;
      if (spend <= cash) {
        const bought = ((spend * FEE_NUM) / FEE_DEN) * SCALE / open;
        if (bought > 0n) {
          cash -= spend;
          qty.set(asset, (qty.get(asset) ?? 0n) + bought);
          trades++;
          process.stderr.write(`fill buy ${asset} pct=${p.pct} trades=${trades}\n`);
        } else if (held === asset) {
          held = null;
        }
      } else if (held === asset) {
        held = null;
      }
    } else {
      const have = qty.get(asset) ?? 0n;
      let amt = have;
      if (p.latestClose > 0n) {
        const want = ((p.equity * BigInt(p.pct)) / 100n) * SCALE / p.latestClose;
        if (want < amt) amt = want;
      }
      if (amt > 0n) {
        const proceeds = (((amt * open) / SCALE) * FEE_NUM) / FEE_DEN;
        qty.set(asset, have - amt);
        cash += proceeds;
        trades++;
        process.stderr.write(`fill sell ${asset} pct=${p.pct} trades=${trades}\n`);
      }
    }
  }
  pending = keep;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== "object") return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== "string" ||
    !ASSETS.includes(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" ||
    typeof close !== "string" ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tt = t as number;
  const openB = BigInt(open);
  const closeB = BigInt(close);
  if (openB === 0n || closeB === 0n) return HOLD;
  if (firstT === null) firstT = tt;
  const step = Math.round((tt - firstT) / STEP_MS);

  settle(asset, tt, openB);

  const price = Number(closeB) / 1e12;
  latestClose.set(asset, closeB);
  const h = logHist.get(asset) ?? [];
  h.push(Math.log(price));
  logHist.set(asset, h);
  const kf = 2 / (EMA_F + 1);
  const ks = 2 / (EMA_S + 1);
  emaF.set(asset, emaF.has(asset) ? price * kf + (emaF.get(asset) as number) * (1 - kf) : price);
  emaS.set(asset, emaS.has(asset) ? price * ks + (emaS.get(asset) as number) * (1 - ks) : price);

  const place = (side: "buy" | "sell", pct: number): object => {
    const e = equity();
    const spend = side === "buy" ? (e * BigInt(pct)) / 100n : 0n;
    if (side === "buy") {
      const reserved = pending
        .filter((p) => p.side === "buy")
        .reduce((s, p) => s + p.spend, 0n);
      if (spend > cash - reserved) return HOLD;
    }
    pending.push({ asset, side, pct, t: tt, equity: e, latestClose: closeB, spend });
    return { action: side, pct };
  };

  // Fallback round trip: sell on the first line of the fallback asset after the buy filled.
  if (fallbackStage === 1 && asset === fallbackAsset && (qty.get(asset) ?? 0n) > 0n) {
    fallbackStage = 2;
    return place("sell", 100);
  }

  // Exit checks run on the held asset's own line.
  if (held === asset && (qty.get(asset) ?? 0n) > 0n) {
    entryPeak = Math.max(entryPeak, price);
    const sig = signal(asset);
    const eq = Number(equity()) / 1e12;
    equityPeak = Math.max(equityPeak, eq);
    const eqdd = equityPeak > 0 ? (equityPeak - eq) / equityPeak : 0;
    const trail = entryPeak > 0 ? (entryPeak - price) / entryPeak : 0;
    const exit =
      trail > TRAIL ||
      (sig !== null && sig.mom < EXIT_MOM) ||
      (sig !== null && price < sig.emaS * (1 - EMA_EXIT)) ||
      eqdd > EQDD_EXIT;
    if (exit) {
      held = null;
      cooldownUntilStep = step + COOLDOWN;
      process.stderr.write(`exit ${asset} step=${step} trail=${trail.toFixed(4)} eqdd=${eqdd.toFixed(4)}\n`);
      return place("sell", 100);
    }
    return HOLD;
  }

  const anyPosition = ASSETS.some((a) => (qty.get(a) ?? 0n) > 0n);
  if (held !== null || anyPosition || pending.length > 0) return HOLD;

  // One-trade minimum: a small round trip in the calmest asset if nothing has traded yet.
  if (step >= FALLBACK_STEP && trades === 0 && fallbackStage === 0) {
    let best: string | null = null;
    let bestVol = Infinity;
    for (const a of ASSETS) {
      const v = recentVol(a);
      if (v !== null && v < bestVol) {
        bestVol = v;
        best = a;
      }
    }
    if (best === asset) {
      fallbackAsset = asset;
      fallbackStage = 1;
      return place("buy", 20);
    }
    return HOLD;
  }

  if (step < cooldownUntilStep || step > LAST_ENTRY_STEP) return HOLD;

  const sigs = new Map<string, Signal>();
  for (const a of ASSETS) {
    const s = signal(a);
    if (s === null) return HOLD;
    sigs.set(a, s);
  }
  let best = ASSETS[0];
  for (const a of ASSETS) {
    if ((sigs.get(a) as Signal).t > (sigs.get(best) as Signal).t) best = a;
  }
  if (best !== asset) return HOLD;
  const s = sigs.get(asset) as Signal;
  if (s.t > T_ENTER && s.mom > MOM_MIN && s.emaF > s.emaS) {
    const frac = Math.min(1, Math.max(0, (s.t - T_ENTER) / T_SCALE));
    const pct = Math.max(20, Math.min(100, Math.round(SIZE_MIN + (SIZE_MAX - SIZE_MIN) * frac)));
    held = asset;
    entryPeak = price;
    process.stderr.write(`enter ${asset} step=${step} pct=${pct} t=${s.t.toFixed(2)} mom=${s.mom.toFixed(4)}\n`);
    return place("buy", pct);
  }
  return HOLD;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}
