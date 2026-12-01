// Night Radar v3 — token launch radar for make.fun bounty token-radar-01.
//
// Reads the sealed DefiLlama snapshot, ranks every protocol that records no
// token (342 of 758) by an implied launch value, and writes:
//   board.json   — the ranked board with a farm plan per row
//   data.js      — the dashboard's data (beside dashboard/, not in it)
//   dashboard/   — the static page (copied from this repo)
//   screenshots/ — the four screenshots (copied from this repo)
//   dossier.json — buildDossier(output, { text_max_bytes: 65536 })
//
// The value model, stated on the dashboard's methodology view:
//   implied = TVL x category ratio x momentum factor x age factor
// where the category ratio is the median market-cap/TVL of tokenized
// protocols in the same category, shrunk toward the market-wide median for
// small samples; momentum comes from the snapshot's 7-day TVL change,
// clamped; the age factor grows with how long the protocol has run with no
// token recorded. Every input is a number the snapshot itself carries.
//
// Run: MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
// Deterministic: two runs write the same bytes. Standard library only.

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  cpSync,
  existsSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

// ---------------------------------------------------------------------------
// Types: the snapshot's ten fields per protocol, nothing else.

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

type SignalClass = 'watchlist' | 'independent' | 'product';

interface Scored {
  p: Protocol;
  cls: SignalClass;
  ratio: number;
  ratioN: number;
  momentum: number;
  ageDays: number | null;
  ageFactor: number;
  implied: number;
  rank: number;
  farmSteps: string[];
}

// ---------------------------------------------------------------------------
// Paths. The program lives at the repository root; the grader runs it with a
// read-only repo and a writable output directory. Resolve everything from
// this file's own location so the working directory does not matter.

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

function inputPath(): string {
  const fromArg = argValue('--input');
  if (fromArg) return fromArg;
  const dir = process.env.MAKEFUN_INPUT_DIR;
  if (dir) return join(dir, 'snapshot.json');
  return '/input/snapshot.json';
}

function outputDir(): string {
  return process.env.MAKEFUN_OUTPUT_DIR || '/output';
}

// ---------------------------------------------------------------------------
// Small numeric helpers. Everything is pure and deterministic.

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}

// ---------------------------------------------------------------------------
// The value model.
//
// Category ratio: for every category, the median market-cap/TVL among the
// snapshot's tokenized protocols in that category that carry a market cap.
// Categories with few samples are shrunk toward the market-wide median
// (weight 4 pseudo-samples), and every ratio is clamped to [0.02, 3] so a
// one-protocol category cannot dominate the board on a fluke. A category
// with no tokenized sample at all takes the market-wide median.
//
// Momentum factor: 1 + clamp(change_7d, -40, +60) / 100, so a protocol that
// grew 60%+ in a week is worth 1.6x its static figure and one that shrank
// 40%+ is worth 0.6x. No reported change means a neutral 1.0.
//
// Age factor: 0.8 + 0.2 * log2(1 + years tracked), so a protocol tracked
// for a year scores 1.0, three years 1.2, seven years 1.4. The longer a
// protocol has run with no token recorded, the more launch value is pent
// up in it. No listed_at means a neutral 1.0, flagged on the dashboard.

const SHRINK_WEIGHT = 4;
const RATIO_MIN = 0.02;
const RATIO_MAX = 3;

interface RatioInfo {
  ratio: number;
  n: number;
  rawMedian: number | null;
}

function computeRatios(snap: Snapshot): {
  overall: number;
  byCategory: Map<string, RatioInfo>;
} {
  const samples = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snap.protocols) {
    const tokenized = !(p.gecko_id === null && p.symbol === null);
    if (!tokenized || p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const r = p.mcap_usd / p.tvl_usd;
    all.push(r);
    const cat = p.category ?? '(none)';
    const list = samples.get(cat);
    if (list) list.push(r);
    else samples.set(cat, [r]);
  }
  const overall = median(all);
  const byCategory = new Map<string, RatioInfo>();
  for (const [cat, list] of samples) {
    const raw = median(list);
    const shrunk =
      (list.length * raw + SHRINK_WEIGHT * overall) /
      (list.length + SHRINK_WEIGHT);
    byCategory.set(cat, {
      ratio: clamp(shrunk, RATIO_MIN, RATIO_MAX),
      n: list.length,
      rawMedian: raw,
    });
  }
  return { overall, byCategory };
}

function momentumFactor(p: Protocol): number {
  if (p.change_7d === null) return 1;
  return 1 + clamp(p.change_7d, -40, 60) / 100;
}

function ageDaysOf(p: Protocol, asOfMs: number): number | null {
  if (p.listed_at === null) return null;
  const listedMs = Date.parse(p.listed_at + 'T00:00:00Z');
  if (!Number.isFinite(listedMs)) return null;
  return Math.max(0, Math.floor((asOfMs - listedMs) / 86400000));
}

function ageFactor(ageDays: number | null): number {
  if (ageDays === null) return 1;
  return 0.8 + 0.2 * Math.log2(1 + ageDays / 365);
}

function impliedValue(
  p: Protocol,
  ratio: number,
  momentum: number,
  ageF: number,
): number {
  const raw = p.tvl_usd * ratio * momentum * ageF;
  return Math.max(1, Math.round(raw));
}

// ---------------------------------------------------------------------------
// Signal class. Every board row records no token, but they are not all the
// same kind of candidate. The snapshot's own watchlist rule separates
// independent pre-token protocols from wrapped, staked and bridged products
// of tokens that already trade; the board applies the same separation as a
// visible class flag instead of silently dropping anyone:
//
//   watchlist    — on the house watchlist (the floor: >= $50M, no token,
//                  not a product of a traded token)
//   product      — records no token, but is a product of one that trades:
//                  a Bridge / Liquid Staking / CEX-style category, a
//                  versioned name, a wrapped/staked word, or an exchange's
//                  name at the front
//   independent  — records no token and is none of the above: a launch
//                  candidate below the watchlist floor or outside its rule
//
// The board ranks all three classes by the same model; the class tells the
// reader how much of the implied value is a launch that could still happen.

const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_FRONT =
  /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

function isProductLinked(p: Protocol): boolean {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return true;
  if (VERSION_MARKER.test(p.name)) return true;
  if (PRODUCT_WORD.test(p.name)) return true;
  if (EXCHANGE_FRONT.test(p.name)) return true;
  return false;
}

function classify(p: Protocol, watchlist: Set<string>): SignalClass {
  if (watchlist.has(p.slug)) return 'watchlist';
  if (isProductLinked(p)) return 'product';
  return 'independent';
}

function recordsNoToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

// ---------------------------------------------------------------------------
// Farm plans. One plan per protocol, built from a per-category family
// template filled with the protocol's own name, primary chain and signal
// figures. Every plan states concrete actions, the gas each action costs on
// that chain, three capital tiers ($50 / $200 / $1,000), the minutes each
// step takes plus a total, and the liquidity risk that ends the farm early.
//
// Gas figures are typical single-transaction costs in US dollars at quiet
// times, stated as estimates on the dashboard; a busy hour can cost more.

const GAS_USD: Record<string, number> = {
  Ethereum: 12,
  Arbitrum: 0.35,
  Base: 0.25,
  Optimism: 0.3,
  Polygon: 0.06,
  Binance: 0.15,
  Solana: 0.01,
  Avalanche: 0.25,
  Sui: 0.02,
  Tron: 0.8,
  Bitcoin: 2.5,
  Berachain: 0.1,
  'Hyperliquid L1': 0.05,
  Monad: 0.05,
  Linea: 0.2,
  Scroll: 0.15,
  Mantle: 0.1,
  'zkSync Era': 0.2,
  Starknet: 0.3,
  Unichain: 0.15,
  Sonic: 0.05,
  Sei: 0.05,
  Aptos: 0.03,
  Near: 0.02,
  TON: 0.05,
  Ripple: 0.01,
  Cardano: 0.3,
  Plasma: 0.05,
  'Robinhood Chain': 0.1,
  Cronos: 0.1,
  Blast: 0.2,
  Katana: 0.1,
  MegaETH: 0.1,
  Fantom: 0.05,
  Celo: 0.02,
};

function gasOf(chain: string): number {
  return GAS_USD[chain] ?? 1.5;
}

function gasText(chain: string): string {
  const g = gasOf(chain);
  return g >= 1 ? '≈$' + g.toFixed(2) : '≈$' + g.toFixed(2);
}

function primaryChain(p: Protocol): string {
  return p.chains.length > 0 ? p.chains[0] : 'Ethereum';
}

// Category -> farm family. The snapshot carries ~45 category spellings; the
// families group them by what a farmer actually does on the protocol.
const FAMILY_OF: Record<string, string> = {
  Lending: 'lending',
  'Uncollateralized Lending': 'lending',
  CDP: 'lending',
  'CDP Manager': 'lending',
  'Collateral Markets': 'lending',
  'Collateral Management': 'lending',
  Dexs: 'dex',
  'Liquidity Manager': 'dex',
  Derivatives: 'derivatives',
  'Options Vault': 'derivatives',
  Options: 'derivatives',
  'Interest Rate Derivatives': 'derivatives',
  'Basis Trading': 'derivatives',
  'Leveraged Farming': 'derivatives',
  Synthetics: 'derivatives',
  Yield: 'yield',
  'Yield Aggregator': 'yield',
  'Risk Curators': 'yield',
  'Onchain Capital Allocator': 'yield',
  Farm: 'yield',
  'Governance Incentives': 'yield',
  'Token Locker': 'yield',
  'Liquid Staking': 'staking',
  'Liquid Restaking': 'staking',
  Restaking: 'staking',
  'Staking Pool': 'staking',
  'Restaked BTC': 'staking',
  'Anchor BTC': 'staking',
  'Decentralized BTC': 'staking',
  Bridge: 'bridge',
  'Canonical Bridge': 'bridge',
  'Cross Chain Bridge': 'bridge',
  RWA: 'rwa',
  Indexes: 'rwa',
  'Stablecoin Wrapper': 'rwa',
  'Dual-Token Stablecoin': 'rwa',
  'Algo-Stables': 'rwa',
  'Stablecoin Issuer': 'rwa',
  CEX: 'cex',
  CeDeFi: 'cex',
  'OTC Marketplace': 'cex',
  Chain: 'chain',
};

function familyOf(p: Protocol): string {
  if (p.category === null) return 'explore';
  return FAMILY_OF[p.category] ?? 'explore';
}

interface Slots {
  name: string;
  chain: string;
  gas: string;
  tvl: string;
  chg: string;
  age: string;
  implied: string;
  rank: string;
}

function fill(template: string, s: Slots): string {
  return template
    .replaceAll('{name}', s.name)
    .replaceAll('{chain}', s.chain)
    .replaceAll('{gas}', s.gas)
    .replaceAll('{tvl}', s.tvl)
    .replaceAll('{chg}', s.chg)
    .replaceAll('{age}', s.age)
    .replaceAll('{implied}', s.implied)
    .replaceAll('{rank}', s.rank);
}

// Family action steps: the middle of every plan. Three steps each, written
// once per family and filled per protocol. The $50/$200/$1,000 tiers and
// the minutes are part of the step text, so the board's farm_steps carry
// the cost and the time without the dashboard.
const FAMILY_STEPS: Record<string, string[]> = {
  lending: [
    'Supply stablecoins to {name} on {chain}: $50 starter, $200 standard, $1,000 full size. One deposit transaction costs {gas} gas and takes 3 minutes; use the deepest USDC or USDT market so the position earns from day one.',
    'Add a second market for breadth: supply the chain native asset (ETH, SOL or the local gas token) at half the stablecoin size, {gas} gas, 3 minutes. Two markets of history usually outscore one large deposit in points programs.',
    'Borrow a small slice and repay it: borrow 10% of the supplied value for 7 days, then repay in full. Two transactions, {gas} gas each, 6 minutes total. A clean borrow-repay cycle is the activity lending airdrops most often reward.',
  ],
  dex: [
    'Provide liquidity on {name} ({chain}) in its deepest pool: $50 starter, $200 standard, $1,000 full size, split 50/50 between the pair. Adding liquidity costs {gas} gas and takes 4 minutes; pick the pool with the highest volume, not the highest advertised APR.',
    'Trade through your own pool weekly: 3 to 5 swaps of $20-$100 each, {gas} gas per swap, 2 minutes each. Volume history is the metric DEX points programs weight most, and small frequent swaps beat one large one.',
    'Widen to a second pair after two weeks: add half the first position size to a stablecoin pair for lower volatility. One transaction, {gas} gas, 4 minutes. Two pools of history cover more snapshot rules than one.',
  ],
  derivatives: [
    'Open a small, hedged position on {name} ({chain}): $50 starter margin, $200 standard, $1,000 full size, at 1-2x leverage on the most liquid market. Opening costs {gas} gas and takes 5 minutes; the goal is open-interest history, not directional profit.',
    'Trade the basis, not the direction: hold a delta-neutral pair (long spot elsewhere, short the perp) so funding, not price, is the exposure. Rebalance weekly, {gas} gas, 5 minutes. Volume plus days-open is what perp points programs count.',
    'Close and reopen once a month: a full close and a fresh open, {gas} gas each, 6 minutes. Realized PnL history and repeated sessions read as a real trader; a single untouched position reads as a farmer.',
  ],
};

Object.assign(FAMILY_STEPS, {
  yield: [
    'Deposit into {name}\'s flagship vault on {chain}: $50 starter, $200 standard, $1,000 full size. One deposit costs {gas} gas and takes 3 minutes; choose the vault with the largest TVL, since points programs snapshot vault balances, not the whole protocol.',
    'Split across two vaults after a week: move a third of the position into a second strategy (a different underlying or a different curator). One move, {gas} gas, 4 minutes. Breadth across strategies is what allocator-style programs reward.',
    'Compound monthly: claim any rewards and redeposit them, {gas} gas, 3 minutes. A growing balance with monthly touches reads as a real user; a static deposit reads as parked capital.',
  ],
  staking: [
    'Stake the base asset through {name} on {chain}: $50 starter, $200 standard, $1,000 full size. Staking costs {gas} gas and takes 3 minutes; keep the receipt token in the same wallet, since snapshots read the wallet that holds it.',
    'Use the receipt token once: supply a small part of it to a lending market or a liquidity pool on {chain}, {gas} gas, 5 minutes. Protocols that later launch governance tokens usually count downstream use, not just the stake itself.',
    'Add a second tranche after 30 days: stake another 25-50% of the first size, {gas} gas, 3 minutes. Two tranches with a month between them show duration, the single strongest signal staking programs measure.',
  ],
  bridge: [
    'Bridge a working amount into {name}\'s home chain ({chain}): $50 starter, $200 standard, $1,000 full size. One bridge transaction costs {gas} gas on the source side and takes 5-15 minutes to settle; keep the receipt, since bridge volume is the metric that counts.',
    'Bridge back out a smaller amount a week later: $20-$100 in the reverse direction, {gas} gas, 10 minutes. Round trips read as real cross-chain use; a one-way transfer reads as a snapshot chase.',
    'Use the destination chain once: one swap or deposit with the bridged funds, {gas} gas, 4 minutes. Bridge programs that launch tokens reward users who stayed and transacted, not passers-through.',
  ],
  rwa: [
    'Buy the tokenized asset on {name} ({chain}): $50 starter, $200 standard, $1,000 full size, in the most liquid tranche (treasury or money-market style). One purchase costs {gas} gas and takes 4 minutes; complete any KYC the issuer requires before sizing up.',
    'Hold through one yield cycle: keep the position at least 30 days and claim the first distribution, {gas} gas, 3 minutes. RWA programs measure holding duration and claimed yield, not purchase size alone.',
    'Add a second asset class: a smaller position in a different underlying (credit, real estate, or an index), {gas} gas, 4 minutes. Two asset classes of history cover more snapshot rules than one large position.',
  ],
  cex: [
    'Trade spot volume on {name}: $50 starter, $200 standard, $1,000 full size, spread over 3-5 trades in the most liquid pairs. Each trade takes 2 minutes; exchange-token launches reward 30-day volume tiers, so steady volume beats one large trade.',
    'Use one earn product: place a third of the balance in the exchange\'s flexible earn or staking product for at least 30 days, 3 minutes to set up. Earn balances are the second metric exchange airdrops and launchpads count.',
    'Keep the account warm monthly: one trade and one earn claim per month, 5 minutes total. Exchanges snapshot activity windows; an account idle for 90 days usually drops out of every tier.',
  ],
  chain: [
    'Bridge a working balance onto {name}: $50 starter, $200 standard, $1,000 full size, through the official bridge. The bridge transaction costs {gas} gas on the source chain and takes 5-15 minutes; chain airdrops snapshot bridged balances first.',
    'Transact weekly on-chain: 3-5 transactions a week (swaps, mints, transfers) at {gas} gas each, 10 minutes total. Active weeks and transaction count are the two metrics chain launches weight most.',
    'Touch three different apps: one DEX swap, one lending deposit, one NFT or game interaction, {gas} gas each, 15 minutes. Breadth across the ecosystem is what separates a chain user from a bridge tourist.',
  ],
  explore: [
    'Use {name}\'s core product on {chain} with real size: $50 starter, $200 standard, $1,000 full size, in its main flow (deposit, trade, mint or play, as the product asks). The first transaction costs {gas} gas and takes 5 minutes.',
    'Repeat the core action weekly for a month: 3-4 sessions of 5-10 minutes, {gas} gas each. Early-product airdrops reward repeated genuine use far more than a single large transaction.',
    'Add the second feature: use one more part of the product (a second market, mode or asset), {gas} gas, 5 minutes. Breadth of feature use is the usual tiebreaker when snapshots are cut.',
  ],
});

// The risk step is family-specific: what ends this farm early, in plain
// words, with the exit trigger stated as a number the reader can check.
const FAMILY_RISK: Record<string, string> = {
  lending:
    'Risk: smart-contract failure and liquidation. Never borrow against the farm position beyond the small test cycle, and withdraw if {name}\'s TVL falls more than 30% in a week or its largest market\'s utilization stays above 95% for days.',
  dex:
    'Risk: impermanent loss and thin exits. Keep pairs to assets you would hold anyway, and withdraw if pool liquidity falls more than 40% in a week or the pair\'s volume dries up for 14 days straight.',
  derivatives:
    'Risk: funding flips and liquidation. Keep leverage at 2x or below, check funding daily while a position is open, and close everything if {name}\'s open interest falls more than 35% in a week.',
  yield:
    'Risk: strategy and curator risk sits under the vault. Read what the vault actually holds before sizing up, and withdraw if the vault\'s TVL falls more than 30% in a week or its yield turns negative for 7 days.',
  staking:
    'Risk: slashing, depeg and lock-up. Prefer liquid receipts over hard locks, and exit if the receipt trades more than 3% below its redemption value for 48 hours or the operator set changes without notice.',
  bridge:
    'Risk: bridge contracts are the most exploited code in crypto. Never leave more on the destination chain than the farm needs, and stop bridging if {name}\'s TVL falls more than 30% in a week or a relayer halts.',
  rwa:
    'Risk: issuer and redemption risk, not market risk. Confirm the redemption terms before the $1,000 tier, and exit if redemptions pause, the attestation goes stale past 45 days, or the secondary price slips 2% under NAV.',
  cex:
    'Risk: custody. An exchange balance is an IOU, so keep only the farming tier on {name} and withdraw profits monthly; stop depositing if withdrawals slow beyond 24 hours or proof-of-reserves reporting lapses.',
  chain:
    'Risk: a young chain can halt or its bridge can pause. Keep the farmed balance at the tier you chose and no more, and stop adding if the chain halts twice in a month or bridged TVL falls more than 35% in a week.',
  explore:
    'Risk: an early product can change its rules or shut a feature overnight. Size at the $50 tier until the product has run a full month without an incident, and exit if TVL falls more than 35% in a week.',
};

function money(n: number): string {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + String(Math.round(n));
}

function changeText(p: Protocol): string {
  if (p.change_7d === null) return 'no 7-day change reported';
  const v = p.change_7d;
  const sign = v >= 0 ? '+' : '';
  return sign + v.toFixed(1) + '% TVL in 7 days';
}

function ageText(ageDays: number | null): string {
  if (ageDays === null) return 'no tracking start recorded';
  if (ageDays < 60) return ageDays + ' days tracked';
  if (ageDays < 730) return Math.round(ageDays / 30.44) + ' months tracked';
  return (ageDays / 365).toFixed(1) + ' years tracked';
}

// The gate wants every farm step between 20 and 600 characters once
// trimmed. Templates are written to fit; this guard keeps an unusually
// long protocol name from pushing a step past the cap, by trimming at a
// word boundary. It is deterministic and, for this snapshot, never fires.
function fitStep(step: string): string {
  const t = step.trim();
  if (t.length <= 600) return t;
  const cut = t.slice(0, 597);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 400 ? cut.slice(0, lastSpace) : cut) + '...';
}

function buildFarmSteps(scored: Scored): string[] {
  const p = scored.p;
  const chain = primaryChain(p);
  const slots: Slots = {
    name: p.name,
    chain,
    gas: gasText(chain),
    tvl: money(p.tvl_usd),
    chg: changeText(p),
    age: ageText(scored.ageDays),
    implied: money(scored.implied),
    rank: String(scored.rank),
  };
  const family = familyOf(p);
  const steps: string[] = [];

  steps.push(
    fill(
      'Why {name} now: {tvl} TVL, {chg}, {age} with no token recorded. Implied launch value {implied}, rank #{rank} of 342 on this radar. Set up a fresh wallet on {chain} and fund it with the tier you chose ({gas} gas, 5 minutes).',
      slots,
    ),
  );
  for (const t of FAMILY_STEPS[family]) steps.push(fill(t, slots));
  steps.push(
    fill(
      'Sustain for 90 days: one touch a week (a claim, a top-up or a rebalance), {gas} gas and 10 minutes a week. Snapshots reward duration and consistency; 90 days of weekly history outranks a single large deposit in almost every program.',
      slots,
    ),
  );
  steps.push(fill(FAMILY_RISK[family], slots));
  steps.push(
    fill(
      'Track weekly: check {name}\'s announcements and its DefiLlama TVL every week (5 minutes). If a token or points program is announced, read its snapshot rules before moving funds; the week before a snapshot is when positioning matters most.',
      slots,
    ),
  );
  return steps.map(fitStep);
}

function planMinutes(family: string): { setup: number; weekly: number } {
  // Rough active minutes: setup day, then per week of upkeep. Stated on the
  // dashboard so a reader can budget the farm before starting it.
  switch (family) {
    case 'derivatives':
      return { setup: 25, weekly: 15 };
    case 'bridge':
      return { setup: 30, weekly: 10 };
    case 'chain':
      return { setup: 35, weekly: 15 };
    case 'cex':
      return { setup: 15, weekly: 5 };
    default:
      return { setup: 20, weekly: 10 };
  }
}

// ---------------------------------------------------------------------------
// Board assembly. Every protocol that records no token is scored, sorted by
// implied value descending (ties broken by TVL, then slug, so the order is
// total and stable), and ranked 1..N. Ranks are therefore exactly 1..N and
// implied values never rise as rank ascends, as the gate requires.

function scoreAll(snap: Snapshot): {
  scored: Scored[];
  overall: number;
  byCategory: Map<string, RatioInfo>;
} {
  const { overall, byCategory } = computeRatios(snap);
  const watchlist = new Set(snap.watchlist);
  const asOfMs = Date.parse(snap.as_of + 'T00:00:00Z');

  const scored: Scored[] = [];
  for (const p of snap.protocols) {
    if (!recordsNoToken(p)) continue;
    const info = byCategory.get(p.category ?? '(none)');
    const ratio = info ? info.ratio : clamp(overall, RATIO_MIN, RATIO_MAX);
    const ratioN = info ? info.n : 0;
    const momentum = momentumFactor(p);
    const ageDays = ageDaysOf(p, asOfMs);
    const ageF = ageFactor(ageDays);
    scored.push({
      p,
      cls: classify(p, watchlist),
      ratio,
      ratioN,
      momentum,
      ageDays,
      ageFactor: ageF,
      implied: impliedValue(p, ratio, momentum, ageF),
      rank: 0,
      farmSteps: [],
    });
  }

  scored.sort((a, b) => {
    if (b.implied !== a.implied) return b.implied - a.implied;
    if (b.p.tvl_usd !== a.p.tvl_usd) return b.p.tvl_usd - a.p.tvl_usd;
    return a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0;
  });
  scored.forEach((s, i) => {
    s.rank = i + 1;
  });
  for (const s of scored) s.farmSteps = buildFarmSteps(s);
  return { scored, overall, byCategory };
}

function boardJson(snap: Snapshot, scored: Scored[]): unknown {
  return {
    title: 'Night Radar — Token Launch Radar',
    as_of: snap.as_of,
    source: snap.source,
    model:
      'implied = TVL x category ratio (median mcap/TVL of tokenized peers, shrunk to the market median) x momentum (7-day change, clamped) x age factor (time tracked with no token)',
    rows: scored.map((s) => ({
      slug: s.p.slug,
      name: s.p.name,
      rank: s.rank,
      implied_value_usd: s.implied,
      farm_steps: s.farmSteps,
      class: s.cls,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: s.ageDays,
    })),
  };
}

// ---------------------------------------------------------------------------
// Dashboard data. Written to data.js in the output root (beside dashboard/,
// not inside it) so the dossier's 65,536-byte source text shows the page's
// code whole instead of spending its budget on rows. The page derives its
// views (momentum leaders, watchlist, recently listed) from these fields,
// so the screenshots and the code agree by construction.

function dashboardData(
  snap: Snapshot,
  scored: Scored[],
  overall: number,
  byCategory: Map<string, RatioInfo>,
): unknown {
  const rows = scored.map((s) => {
    const mins = planMinutes(familyOf(s.p));
    return {
      rank: s.rank,
      slug: s.p.slug,
      name: s.p.name,
      cls: s.cls,
      category: s.p.category ?? 'Uncategorized',
      chains: s.p.chains,
      chain: primaryChain(s.p),
      tvl: s.p.tvl_usd,
      chg: s.p.change_7d,
      age: s.ageDays,
      listed: s.p.listed_at,
      ratio: round4(s.ratio),
      ratioN: s.ratioN,
      momentum: round4(s.momentum),
      ageF: round4(s.ageFactor),
      implied: s.implied,
      farm: s.farmSteps,
      family: familyOf(s.p),
      setupMin: mins.setup,
      weeklyMin: mins.weekly,
      gas: gasText(primaryChain(s.p)),
    };
  });

  // The comparison section: protocols whose token already trades, largest
  // market caps first. Their mcap/TVL ratios are the model's raw material,
  // so the reader can check the category ratios against them.
  const trading = snap.protocols
    .filter(
      (p) => !recordsNoToken(p) && p.mcap_usd !== null && p.tvl_usd > 0,
    )
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 40)
    .map((p) => ({
      name: p.name,
      symbol: p.symbol,
      category: p.category ?? 'Uncategorized',
      tvl: p.tvl_usd,
      mcap: p.mcap_usd,
      ratio: round4((p.mcap_usd ?? 0) / p.tvl_usd),
    }));

  const categories = [...byCategory.entries()]
    .map(([name, info]) => ({
      name,
      ratio: round4(info.ratio),
      raw: info.rawMedian === null ? null : round4(info.rawMedian),
      n: info.n,
    }))
    .sort((a, b) => b.ratio - a.ratio);

  // Worked examples: the board's top three, with every factor shown so a
  // reader can redo the arithmetic from the snapshot's own numbers.
  const examples = scored.slice(0, 3).map((s) => ({
    rank: s.rank,
    name: s.p.name,
    cls: s.cls,
    category: s.p.category ?? 'Uncategorized',
    tvl: s.p.tvl_usd,
    ratio: round4(s.ratio),
    ratioN: s.ratioN,
    chg: s.p.change_7d,
    momentum: round4(s.momentum),
    age: s.ageDays,
    ageF: round4(s.ageFactor),
    implied: s.implied,
  }));

  const chainCounts = new Map<string, number>();
  for (const s of scored) {
    for (const c of s.p.chains) {
      chainCounts.set(c, (chainCounts.get(c) ?? 0) + 1);
    }
  }
  const chains = [...chainCounts.entries()]
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));

  const preTvl = scored.reduce((a, s) => a + s.p.tvl_usd, 0);
  const classCounts = { watchlist: 0, independent: 0, product: 0 };
  for (const s of scored) classCounts[s.cls] += 1;

  return {
    asOf: snap.as_of,
    source: snap.source,
    floor: snap.floor_usd,
    overallRatio: round4(overall),
    stats: {
      preToken: scored.length,
      tokenized: snap.protocols.length - scored.length,
      watchlist: snap.watchlist.length,
      preTvl,
      topImplied: scored.length > 0 ? scored[0].implied : 0,
      classCounts,
    },
    rows,
    trading,
    categories,
    examples,
    chains,
  };
}

// ---------------------------------------------------------------------------
// Output. The output directory itself is never removed (the grader's parent
// is read-only); it is created when missing and only its contents are
// cleared, so a second run writes over a clean slate and both runs agree.

function prepareOutput(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

function writeOutputs(
  snap: Snapshot,
  scored: Scored[],
  overall: number,
  byCategory: Map<string, RatioInfo>,
): void {
  const out = outputDir();
  prepareOutput(out);

  const board = boardJson(snap, scored);
  writeFileSync(join(out, 'board.json'), JSON.stringify(board, null, 1) + '\n');

  const data = dashboardData(snap, scored, overall, byCategory);
  writeFileSync(
    join(out, 'data.js'),
    'window.RADAR = ' + JSON.stringify(data) + ';\n',
  );

  cpSync(join(REPO_ROOT, 'dashboard'), join(out, 'dashboard'), {
    recursive: true,
  });
  cpSync(join(REPO_ROOT, 'screenshots'), join(out, 'screenshots'), {
    recursive: true,
  });

  const dossier = buildDossier(out, { text_max_bytes: 65536 });
  writeFileSync(join(out, 'dossier.json'), dossier);
}

// ---------------------------------------------------------------------------
// Self-checks. The sealed gate re-checks all of this; failing here, loudly,
// is better than handing in an invalid entry. Every check passes by
// construction for this snapshot.

function selfCheck(snap: Snapshot, scored: Scored[]): void {
  const fail = (msg: string): never => {
    throw new Error('self-check: ' + msg);
  };
  if (scored.length < 100 || scored.length > 4000) {
    fail('board rows ' + scored.length + ' outside 100..4000');
  }
  const slugs = new Set<string>();
  const known = new Set(snap.protocols.map((p) => p.slug));
  for (const s of scored) {
    if (slugs.has(s.p.slug)) fail('duplicate slug ' + s.p.slug);
    slugs.add(s.p.slug);
    if (!known.has(s.p.slug)) fail('slug not in snapshot: ' + s.p.slug);
    if (!Number.isInteger(s.implied) || s.implied < 1 || s.implied > 1e14) {
      fail('implied out of range for ' + s.p.slug);
    }
    if (s.farmSteps.length < 3 || s.farmSteps.length > 12) {
      fail('farm steps count for ' + s.p.slug);
    }
    for (const step of s.farmSteps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) {
        fail('farm step length ' + len + ' for ' + s.p.slug);
      }
    }
  }
  for (const slug of snap.watchlist) {
    if (!slugs.has(slug)) fail('watchlist slug missing: ' + slug);
  }
  for (let i = 0; i < scored.length; i++) {
    if (scored[i].rank !== i + 1) fail('rank sequence broken at ' + i);
    if (i > 0 && scored[i].implied > scored[i - 1].implied) {
      fail('implied rises at rank ' + (i + 1));
    }
  }
  const first = scored[0].implied;
  if (scored.every((s) => s.implied === first)) {
    fail('all implied values equal');
  }
}

// ---------------------------------------------------------------------------

function main(): void {
  const snap = JSON.parse(readFileSync(inputPath(), 'utf8')) as Snapshot;
  const { scored, overall, byCategory } = scoreAll(snap);
  selfCheck(snap, scored);
  writeOutputs(snap, scored, overall, byCategory);
  const top = scored[0];
  console.log(
    'night-radar v3: ' +
      scored.length +
      ' pre-token rows, top ' +
      top.p.name +
      ' at ' +
      money(top.implied) +
      '; outputs in ' +
      outputDir(),
  );
}

main();
