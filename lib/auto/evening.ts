import { loadData, type DataRequest, type DataResponse } from "../data/server";
import { staleWarnings } from "../data/stale";
import { runBacktest } from "../engine/engine";
import { dividendTaxFn, KR_DIVIDEND_TAX } from "../engine/dividends";
import type { DividendData, Rebalance } from "../engine/types";
import type { Holding } from "../kis/trading";
import { generate, normalizeSpec } from "../strategies/builder";
import { cycle, cycleParams, cycleStatus, cycleWarmup, normalizeCycleSpec } from "../strategies/cycle";
import { builtinOfCode, compileStrategy, STRATEGIES, type Params } from "../strategies";
import { splitNotes } from "./notes";
import { loadSettings } from "../settings/store";
import { intradayOn, parkOn, planKind, type AutoPlan } from "./store";
import { runStrategyCode } from "../sandbox";
import { kst, minusDays } from "./time";
import { isMixed, marketOf, planMarket, planMarkets, type Market } from "./session";
import { closedAround, nextTradingDay } from "./calendar";
import { tradingDay } from "../market/holidays";
import { backfillRequest } from "../data/backfillPick";
import { withCode } from "../strategies/universe";

type Env = Record<string, string | undefined>;

export interface AutoOrder {
  ticker: string;
  name: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  amount: number;
  curQty: number;
  targetQty: number;
  note?: string;
  retry?: number;
}

export interface SellLevel {
  ticker: string;
  name: string;
  price: number;
  close: number;
  gap: number;
  kind: "drop" | "stop_loss" | "take_profit";
  label: string;
  qty?: number;
  usd?: number;
}

export interface EveningReport {
  runDate: string;
  ranAt: string;
  trigger: "schedule" | "manual";
  status: "ok" | "holiday" | "error";
  label: string;
  dataDate?: string;
  lossStop?: { loss: number; limit: number };
  accountTotal?: number;
  accountCash?: number;
  accountStock?: number;
  accountPnl?: number;
  /** 누적 손익·수익률 (입출금 뺀, 계좌 화면과 같은 값) */
  cum?: { profit: number; ret: number };
  kept?: boolean;
  targets?: { ticker: string; name: string; targetQty: number; curQty: number; price: number; weight: number; outside?: boolean }[];
  orders: AutoOrder[];
  sellLevels: SellLevel[];
  intraday?: boolean;
  market?: Market;
  markets?: Market[];
  fx?: number;
  holdingsFrom?: "account" | "backtest";
  account?: "real" | "mock" | "manual";
  warnings: string[];
  error?: string;
  /** 휴장이 아니라 지난 계산 뒤로 새 시세가 없어 건너뜀 */
  noData?: boolean;
  /** 남는 현금을 넣는 금리 ETF */
  park?: string;
  /** 다음 한국 거래일이 내일이 아니면 그 날짜 */
  orderDay?: string;
  /** 리밸런싱 날 목표 수량을 계산한 실제 계좌의 전략 몫 */
  base?: number;
  /** 전략이 계산한 종목별 수치 (모멘텀 등, %) */
  scores?: { cols: string[]; rows: { ticker: string; name: string; values: (number | null)[] }[] };
  /** 매일 같은 계산 설명 (알림엔 안 넣음) */
  notes?: string[];
}

interface Prepared { fn?: (ctx: any, p: Params) => any; code?: string; p: Params; warmup: number; rebalance: Rebalance; stopLoss: number | null; takeProfit: number | null }

const pctFrac = (t: string) => (t.trim() === "" ? null : Number(t) / 100);

export function preparePlan(plan: AutoPlan): Prepared {
  if (!plan.strategy) {
    const b = STRATEGIES.find((x) => x.id === plan.builtin);
    if (!b) throw new Error(`'${plan.builtin}' 기본 전략이 없습니다.`);
    const p = Object.fromEntries(b.params.map((x) => [x.key, x.default]));
    return { fn: b.targetWeights, p, warmup: b.warmup(p), rebalance: b.rebalance, stopLoss: b.stopLoss, takeProfit: b.takeProfit };
  }
  const s = plan.strategy;
  const common = { stopLoss: pctFrac(s.stopLoss), takeProfit: pctFrac(s.takeProfit) };
  if (s.cycle) {
    const spec = normalizeCycleSpec(s.cycle);
    return { ...common, fn: cycle, p: cycleParams(spec), warmup: cycleWarmup(spec), rebalance: "D" };
  }
  if (s.builder) {
    const g = generate(normalizeSpec(s.builder));
    return { ...common, fn: compileStrategy(g.code), p: g.params, warmup: g.warmup, rebalance: s.rebalance };
  }
  let p: Params = {};
  try { p = JSON.parse(s.params); } catch { }
  const base = { ...common, p, warmup: s.warmup, rebalance: s.rebalance };
  const b = builtinOfCode(s.code);
  return b ? { ...base, fn: b.targetWeights } : { ...base, code: s.code };
}

export interface EveningDeps {
  load?: (q: DataRequest) => Promise<DataResponse>;
  holdings?: () => Promise<{ env: "real" | "mock" | "manual"; holdings: Holding[]; total?: number; cash?: number; stock?: number; note?: string; usdCash?: number }>;
  accountBase?: number;
  /** 운용을 시작한 날 계좌 평가액: 전략 계산의 시작 금액 */
  startTotal?: number;
  now?: number;
  env?: Env;
  maxLoss?: number;
  manual?: { others: "sell" | "keep"; feeRate?: number };
  prevDataDate?: string;
  unfinished?: Unfinished[];
  user?: string;
  /** 실전 운용 금액 상한 */
  cap?: number;
  /** 계좌에서 전략 몫이 아닌 돈 (입출금 반영을 끈 계좌의 운용 시작 뒤 입출금) */
  extra?: number;
  /** 이 운용이 예전에 담았던 종목: 전략 목록에서 빠졌어도 리밸런싱 날 팖 */
  former?: string[];
  /** 예약 계산에서 다시 시도할 기회가 남았으면 false: 아직 안 들어온 시세를 기다림 */
  lastTry?: boolean;
  /** 미리 보기: 오늘을 리밸런싱 날로 봄 */
  forceDue?: boolean;
}

export const WAITING = "시세가 아직 없습니다. 잠시 뒤 다시 계산합니다.";

export interface Unfinished { ticker: string; side: "buy" | "sell"; qty: number; retry: number }


type Bars = DataResponse["data"];

export function padTrailing(data: Bars, maxDays = 7, until?: string): Bars {
  const dates = [...new Set([...Object.values(data).flatMap((b) => b.map((x) => x.date)), ...(until ? [until] : [])])].sort();
  const lastAll = dates.at(-1);
  if (!lastAll) return data;
  const out: Bars = {};
  for (const [t, bars] of Object.entries(data)) {
    const last = bars.at(-1);
    if (!last || last.date >= lastAll || last.date < minusDays(lastAll, maxDays)) { out[t] = bars; continue; }
    const c = last.close;
    out[t] = [...bars, ...dates.filter((d) => d > last.date).map((date) => ({ ...last, date, open: c, high: c, low: c, close: c, volume: 0 }))];
  }
  return out;
}

/** 전략 종목 중 거의 안 출렁이는 종목(최근 60일 분배금 포함 변동성 연 3% 미만, lowest 면 20% 미만 중 가장 낮은 것. rotation_plus park 와 같은 기준) */
export function parkTicker(tickers: string[], data: Bars, divs?: DividendData, lowest = false): string | null {
  let best: string | null = null, bestV = Infinity;
  for (const t of tickers) {
    const b = data[t];
    if (!b || b.length < 61 || !(b[b.length - 1].close > 0)) continue;
    const add = new Map<number, number>();
    for (const x of divs?.[t] ?? []) {
      const i = b.findIndex((y) => y.date >= x.date);
      if (i > 0) add.set(i, (add.get(i) ?? 0) + x.amount);
    }
    const r: number[] = [];
    for (let i = b.length - 60; i < b.length; i++) if (b[i - 1].close > 0) r.push((b[i].close + (add.get(i) ?? 0)) / b[i - 1].close - 1);
    if (r.length < 20) continue;
    const m = r.reduce((a, x) => a + x, 0) / r.length;
    const v = Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / (r.length - 1)) * Math.sqrt(252);
    if (v > 0 && v < (lowest ? 0.2 : 0.03) && v < bestV) { best = t; bestV = v; }
  }
  return best;
}

/** 백테스트와 같은 리밸런싱 무시 폭: 목표와의 차이가 평가액의 이 비율보다 작으면 사고팔지 않음 (전부 팔기·새로 사기는 예외) */
const BAND = 0.02;
const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

// 판 돈이 결제·환전되기까지 며칠은 현금이 안 보일 수 있어, 그 뒤에만 계좌 현금으로 살 수 있는 만큼으로 줄임
const CASH_CAP_RETRY = 5;

export async function runEvening(plan: AutoPlan, trigger: EveningReport["trigger"], deps: EveningDeps = {}): Promise<EveningReport> {
  const now = deps.now ?? Date.now();
  const k = kst(now);
  const base: EveningReport = { runDate: k.date, ranAt: new Date(now).toISOString(), trigger, status: "ok", label: plan.label, orders: [], sellLevels: [], warnings: [] };
  try {
    const r = await evening(plan, base, deps);
    const { warnings, notes } = splitNotes(r);
    return { ...r, warnings, ...(notes.length ? { notes } : {}) };
  } catch (e) {
    return { ...base, status: "error", error: (e as Error).message };
  }
}

async function evening(plan: AutoPlan, r: EveningReport, deps: EveningDeps): Promise<EveningReport> {
  const st = preparePlan(plan);
  const def = loadSettings(deps.env).backtest;
  // 한국투자증권 시세는 호출 한도를 아끼려고 계산에선 쓰지 않음
  const source = def.source === "kis" ? "naver" : def.source;
  // 섞은 운용은 미국 장이 끝난 다음 날 아침에 어제까지 시세로 계산 (두 시장 모두 같은 날 종가)
  const mixed = isMixed(plan);
  const end = mixed ? minusDays(r.runDate, 1) : r.runDate;
  const loadStart = minusDays(plan.startDate, Math.max(400, Math.ceil(st.warmup * 1.5) + 30));
  const u = plan.strategy?.universe;
  const bf = plan.tickers.length && u?.backfill ? backfillRequest(u.backfill, plan.tickers) : undefined;
  const d = await (deps.load ?? loadData)({ source, start: loadStart, end, tickers: plan.tickers.length ? plan.tickers : undefined,
    universeSize: u?.mode === "top" ? u.size : def.universeSize, dividends: true, indices: false, ...(bf ? { backfill: bf } : {}) });
  let lost = plan.tickers.filter((t) => !d.data[t]?.length);
  if (lost.length && source === "naver") {
    try {
      const x = await (deps.load ?? loadData)({ source: "kis", start: loadStart, end, tickers: lost, dividends: true, indices: false });
      const got = lost.filter((t) => x.data[t]?.length);
      for (const t of got) {
        d.data[t] = x.data[t];
        d.names[t] = x.names[t] ?? t;
        if (x.dividends?.[t]) (d.dividends ??= {})[t] = x.dividends[t];
        if (x.taxFree?.includes(t)) (d.taxFree ??= []).push(t);
      }
      d.fx ??= x.fx;
      d.warnings = d.warnings.filter((w) => !got.some((t) => w.startsWith(`${t} 건너뜀`)));
      lost = lost.filter((t) => !got.includes(t));
    } catch { /* 증권사도 안 되면 아래에서 다시 시도 */ }
  }
  if (lost.length && deps.lastTry === false) throw new Error(`${lost.join(", ")} ${WAITING}`);
  const lastDates = Object.values(d.data).map((b) => b.at(-1)?.date ?? "").filter(Boolean);
  const dataDate = [...lastDates, d.benchmark?.at(-1)?.date ?? ""].sort().at(-1) ?? "";
  if (!dataDate) throw new Error("시세를 받지 못했습니다.");
  r.dataDate = dataDate;
  const market = planMarket(plan);
  let data = d.data;
  if (mixed) {
    r.markets = planMarkets(plan);
    const lastOf = (m: Market) => plan.tickers.filter((t) => marketOf(t) === m).map((t) => d.data[t]?.at(-1)?.date ?? "").sort().at(-1) ?? "";
    const kr = lastOf("KR"), us = lastOf("US");
    const late = r.markets.filter((m) => (m === "KR" ? kr : us) < end && tradingDay(m, end, deps.env).open);
    const lateNames = late.map((m) => (m === "KR" ? "한국" : "미국")).join("·");
    if (late.length && deps.lastTry === false) throw new Error(`${lateNames} ${end} ${WAITING}`);
    // 끝내 못 받아도 거래일이었으므로 그날까지 이어 월말 리밸런싱을 놓치지 않게
    const newest = [kr, us, ...(late.length ? [end] : [])].sort().at(-1) ?? "";
    r.dataDate = newest || dataDate;
    if (!newest || (deps.prevDataDate && newest <= deps.prevDataDate)) {
      return { ...r, status: "holiday", noData: true, warnings: [`지난 계산 뒤로 새 시세가 없어 건너뜁니다. 마지막 시세 한국 ${kr || "없음"}, 미국 ${us || "없음"}.`] };
    }
    if (late.length) r.warnings.push(`${lateNames} ${end} 시세를 받지 못해 그 시장 종목은 그 전 종가로 계산했습니다.`);
    else if (kr && us && kr !== us) r.warnings.push(`${kr < us ? "한국" : "미국"} 시장이 ${kr < us ? us : kr}에 쉬어 그 시장 종목은 ${kr < us ? kr : us} 종가로 계산했습니다.`);
    r.fx = d.fx?.at(-1)?.close;
    data = padTrailing(d.data, 7, late.length ? end : undefined);
  } else if (market === "US") {
    r.market = "US";
    const us = plan.tickers.map((t) => d.data[t]?.at(-1)?.date ?? "").sort().at(-1) ?? "";
    r.dataDate = us || dataDate;
    // 새 미국 시세가 없으면(미국 휴장) 같은 신호로 두 번 주문하지 않게 건너뜀
    if (!us || (deps.prevDataDate && us <= deps.prevDataDate)) {
      return { ...r, status: "holiday", noData: true, warnings: [`지난 계산 뒤로 새 미국 시세가 없어 건너뜁니다. 마지막 시세 ${us || "없음"}.`] };
    }
    r.fx = d.fx?.at(-1)?.close;
  } else if (dataDate < r.runDate) {
    if (r.trigger !== "manual") return { ...r, status: "holiday", warnings: [`오늘(${r.runDate}) 시세가 없어 휴장일로 보고 건너뜁니다. 마지막 시세 ${dataDate}.`] };
    r.warnings.push(`오늘(${r.runDate}) 시세가 없어 마지막 시세(${dataDate})로 계산했습니다.`);
  }
  const close = (t: string) => { const b = d.data[t]; return b?.length ? b[b.length - 1].close : NaN; };
  let real: Map<string, number> | null = null;
  let usdCash = 0;
  const acctPx = new Map<string, { price: number; name: string }>();
  if (deps.holdings) {
    try {
      const h = await deps.holdings();
      real = new Map(h.holdings.map((x) => [x.code, x.qty]));
      for (const x of h.holdings) acctPx.set(x.code, { price: x.price > 0 ? x.price : x.avgPrice, name: x.name });
      r.holdingsFrom = "account"; r.account = h.env;
      if (h.note) r.warnings.push(`계좌 평가: ${h.note}`);
      if (h.total == null && h.cash != null) {
        const stock = h.holdings.reduce((a, x) => a + x.qty * (close(x.code) > 0 ? close(x.code) : x.price > 0 ? x.price : x.avgPrice), 0);
        h.total = h.cash + stock; h.stock = stock;
      }
      if (h.usdCash != null) usdCash = h.usdCash;
      if (h.total != null) {
        r.accountTotal = Math.round(h.total); r.accountCash = Math.round(h.cash ?? 0); r.accountStock = Math.round(h.stock ?? 0);
        if (deps.accountBase != null) r.accountPnl = Math.round(h.total - deps.accountBase);
      }
    } catch (e) {
      r.warnings.push(`계좌 잔고를 읽지 못했습니다: ${(e as Error).message}`);
    }
  }
  // 운용 시작일 저녁에 첫 계산 → 다음 거래일이 첫 매매
  const startDate = minusDays(plan.startDate, -1);
  const runOpts = {
    data, benchmark: d.benchmark, names: d.names, universe: d.universe, startDate, initialCash: [deps.startTotal, r.accountTotal].find((v) => v != null && v > 0) ?? 10_000_000, monthlyDeposit: 0,
    dividends: d.dividends,
    settings: { rebalance: st.rebalance, stopLoss: st.stopLoss, takeProfit: st.takeProfit, rebalanceBand: BAND, warmup: st.warmup, intraday: intradayOn(plan),
      // 운용 시작일에 바로 전략 비중대로 (월 전략이 다음 달까지 현금으로 기다리지 않게)
      rebalanceAtStart: true, closedDays: closedAround(planMarkets(plan), r.dataDate ?? dataDate, deps.env) },
    costs: { commission: def.commission / 100, slippage: def.slippage / 100, sellTax: def.sellTax == null ? null : def.sellTax / 100, ...(d.taxFree ? { taxFree: d.taxFree } : {}), ...(d.fx ? { us: { commission: def.usCommission / 100, fx: def.usFx / 100 } } : {}) },
  };
  const res = st.code != null
    ? await runStrategyCode({ opts: runOpts, taxKr: KR_DIVIDEND_TAX, code: st.code, params: st.p })
    : runBacktest({ ...runOpts, dividendTax: dividendTaxFn(KR_DIVIDEND_TAX), strategy: (ctx) => st.fn!(ctx, st.p) });
  r.warnings.push(...d.warnings, ...staleWarnings(d, end));
  const name = (t: string) => d.names[t] ?? t;
  const btQty = new Map(res.finalPositions.map((x) => [x.ticker, x.qty]));

  if (r.accountPnl != null && deps.accountBase != null && deps.accountBase > 0) {
    const loss = (-r.accountPnl / deps.accountBase) * 100;
    if (deps.maxLoss && deps.maxLoss > 0 && loss >= deps.maxLoss) {
      r.lossStop = { loss, limit: deps.maxLoss };
      if (loss > 100) r.warnings.unshift("계좌 손익이 기준 평가액보다 크게 줄었습니다. 계좌 평가액을 잘못 읽었을 수 있으니 계좌 화면의 성과 카드에서 \"손익 처음부터\"를 누르고 다시 켜세요.");
      r.warnings.unshift(`기준 평가액 대비 ${loss.toFixed(1)}% 손실로 손실 한도(${deps.maxLoss}%)에 닿아 자동 매매를 멈춥니다. 다시 켜려면 계좌 화면에서 켜고 저장하세요.`);
    }
  }

  const sig = res.signal;
  if (sig?.scores && Object.keys(sig.scores).length) {
    const cols = [...new Set(Object.values(sig.scores).flatMap((o) => Object.keys(o)))];
    const val = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
    const rows = Object.entries(sig.scores).map(([t, o]) => ({ ticker: t, name: name(t), values: cols.map((c) => val(o[c])) }))
      .sort((a, b) => (b.values[0] ?? -Infinity) - (a.values[0] ?? -Infinity));
    r.scores = { cols, rows };
  }
  if (!sig) r.warnings.push(`준비 기간(${st.warmup}영업일)이 아직 안 끝나 오늘은 신호가 없습니다.`);
  // 주·월·분기 전략은 주기상 매매할 날에만 실제 계좌 평가액 × 비중으로 맞추고, 그 사이엔 사고팔지 않음
  const due = !!sig && !sig.kept && (sig.due !== false || !!deps.forceDue);
  const man = deps.manual && real ? deps.manual : null;
  const cur = (t: string) => real?.get(t) ?? 0;
  const pxOf = (t: string) => { const c = close(t); return c > 0 ? c : acctPx.get(t)?.price ?? NaN; };
  const strategyTickers = new Set([...(plan.tickers.length ? plan.tickers : []), ...(sig?.picks ?? []).map((x) => x.ticker), ...btQty.keys(),
    ...(man ? [] : (plan.sellOthers ? [...(real?.keys() ?? [])] : deps.former ?? []).filter((t) => planMarkets(plan).includes(marketOf(t))))]);
  const outside = real ? [...real.entries()].filter(([t, q]) => q > 0 && !strategyTickers.has(t)) : [];
  const outsideValue = outside.reduce((a, [t, q]) => a + q * (pxOf(t) || 0), 0);

  const share = (total: number, warn: boolean) => {
    if (man) return Math.max(0, total - (man.others === "keep" ? outsideValue : 0));
    const avail = total - outsideValue;
    let b = Math.max(0, deps.extra != null ? Math.min(total - deps.extra, avail) : avail);
    if (deps.cap && deps.cap > 0) {
      const lim = deps.cap + Math.max(0, r.accountPnl ?? 0);
      if (b > lim) { b = lim; if (warn) r.warnings.push(`계좌 평가액이 실전 운용 금액 상한(${won(deps.cap)})과 그동안의 수익을 넘어 그만큼만 운용합니다.`); }
    }
    return b;
  };
  let base: number | null = null;
  if (due && real && r.accountTotal != null) {
    base = share(r.accountTotal, true);
    r.base = Math.round(base);
  } else if (due) {
    const why = "계좌 평가액을 읽지 못해 오늘은 리밸런싱 주문을 내지 않았습니다.";
    if (r.trigger === "schedule" && deps.holdings) throw new Error([why, ...r.warnings.filter((w) => w.startsWith("계좌 "))].join(" "));
    r.warnings.push(why);
  }

  // 리밸런싱 날 남는 비중과 그 사이에 생긴 현금(입금·분배금·1주 단위로 남은 돈)을 금리 ETF에
  const park = sig && parkOn(plan) && planKind(plan) !== "cycle" && st.rebalance !== "D" && plan.tickers.length
    ? parkTicker(plan.tickers, d.data, d.dividends, st.p?.park === 2) : null;
  if (park) r.park = park;

  if (base != null && sig) {
    const weights = new Map<string, number>(sig.picks.map((x) => [x.ticker, x.weight] as [string, number]));
    for (const t of btQty.keys()) if (!weights.has(t)) weights.set(t, 0);
    for (const [t, q] of real!) if (q > 0 && strategyTickers.has(t) && !weights.has(t)) weights.set(t, 0);
    const notes = { ...(sig.notes ?? {}) };
    if (park) {
      const rest = 1 - [...weights.values()].reduce((a, w) => a + Math.max(0, w), 0);
      if (rest > 0.005) { weights.set(park, (weights.get(park) ?? 0) + rest); notes[park] = `남는 현금 ${(rest * 100).toFixed(0)}%`; }
    }
    r.targets = [];
    for (const [t, w] of weights) {
      const px = pxOf(t);
      if (!(px > 0)) { r.warnings.push(`${name(t)}(${t}) 가격을 몰라 주문 목록에서 뺐습니다.`); continue; }
      const c = cur(t);
      const tq = Math.max(0, Math.floor((base * w) / px));
      if (tq > 0 || c > 0) r.targets.push({ ticker: t, name: name(t), targetQty: tq, curQty: c, price: px, weight: w });
      const diff = tq - c;
      if (!diff || (tq > 0 && c > 0 && Math.abs(diff) * px < base * BAND)) continue;
      r.orders.push({ ticker: t, name: name(t), side: diff > 0 ? "buy" : "sell", qty: Math.abs(diff), price: px, amount: Math.abs(diff) * px, curQty: c, targetQty: tq,
        note: notes[t] ?? (!man && plan.tickers.length && !plan.tickers.includes(t) ? (deps.former?.includes(t) ? "전략 종목에서 빠져 매도" : "전략에 없는 종목 매도") : diff > 0 ? "목표 보유보다 적어 매수" : "목표 보유보다 많아 매도") });
    }
  }
  if (!man && deps.unfinished?.length) {
    for (const u of [...deps.unfinished].sort((a, b) => (a.side === b.side ? 0 : a.side === "sell" ? -1 : 1))) {
      const o = r.orders.find((x) => x.ticker === u.ticker && x.side === u.side);
      if (o) { o.retry = u.retry + 1; o.note = `${o.note ? `${o.note} · ` : ""}지난번에 못 한 주문 다시 (${u.retry + 1}번째)`; continue; }
      if (due || (park && u.ticker === park && u.side === "buy")) continue;
      const px = close(u.ticker);
      let qty = u.side === "sell" ? Math.min(u.qty, cur(u.ticker)) : u.qty;
      if (u.side === "buy" && u.retry >= CASH_CAP_RETRY && r.accountCash != null) {
        const sells = r.orders.reduce((a, o) => a + (o.side === "sell" ? o.amount : -o.amount), 0);
        qty = Math.min(qty, Math.max(0, Math.floor((r.accountCash + sells) / (px * 1.01))));
      }
      if (!(px > 0) || !(qty > 0)) continue;
      const c = cur(u.ticker);
      r.orders.push({ ticker: u.ticker, name: name(u.ticker), side: u.side, qty, price: px, amount: qty * px, curQty: c, targetQty: u.side === "buy" ? c + qty : c - qty,
        retry: u.retry + 1, note: `지난번에 못 한 주문 다시 (${u.retry + 1}번째)` });
    }
  }
  if (park && !due && real && r.accountTotal != null && r.accountCash != null) {
    const px = close(park);
    const held = [...strategyTickers].reduce((a, t) => a + cur(t) * (pxOf(t) || 0), 0);
    const pending = r.orders.filter((o) => o.side === "buy").reduce((a, o) => a + o.amount, 0);
    const cash = marketOf(park) === "US" ? usdCash : r.accountCash - usdCash;
    const spare = Math.min(cash, share(r.accountTotal, false) - held) - pending;
    const qty = px > 0 ? Math.floor((spare * 0.995) / px) : 0;
    if (qty > 0) {
      const c = cur(park);
      r.orders.push({ ticker: park, name: name(park), side: "buy", qty, price: px, amount: qty * px, curQty: c, targetQty: c + qty, note: `남는 현금 약 ${won(spare)}을 금리 ETF에` });
    }
  }
  if (man && base != null) {
    for (const [t, q] of outside) r.targets!.push({ ticker: t, name: d.names[t] ?? acctPx.get(t)?.name ?? t, targetQty: man.others === "sell" ? 0 : q, curQty: q, price: pxOf(t) || 0, weight: 0, outside: true });
    if (man.others === "sell") for (const [t, q] of outside) {
      const px = pxOf(t);
      if (!(px > 0)) { r.warnings.push(`${acctPx.get(t)?.name ?? t}(${t}) 가격을 몰라 정리 매도 안내에서 뺐습니다.`); continue; }
      r.orders.push({ ticker: t, name: d.names[t] ?? acctPx.get(t)?.name ?? t, side: "sell", qty: q, price: px, amount: q * px, curQty: q, targetQty: 0, note: "전략에 없는 종목 정리 (판 돈으로 전략 종목 매수)" });
    }
    else if (outside.length) r.warnings.push(`전략에 없는 보유 종목 ${outside.length}개(약 ${won(outsideValue)})는 그대로 두고, 나머지 ${won(base)}으로 전략을 계산했습니다.`);
    const fee = man.feeRate ?? 0.003;
    const avail = (r.accountCash ?? 0) + r.orders.filter((o) => o.side === "sell").reduce((a, o) => a + o.amount * (1 - fee), 0);
    const buys = r.orders.filter((o) => o.side === "buy");
    const need = buys.reduce((a, o) => a + o.amount * (1 + fee), 0);
    if (need > avail && need > 0) {
      const k = Math.max(0, avail) / need;
      for (const o of buys) { o.qty = Math.floor(o.qty * k); o.amount = o.qty * o.price; o.targetQty = o.curQty + o.qty; }
      r.orders = r.orders.filter((o) => o.qty > 0);
      r.warnings.push(`매수에 약 ${won(need)}이 필요한데 예수금과 매도 대금이 약 ${won(avail)}이라 매수 수량을 줄였습니다. 입금하면 다음 계산에서 나머지를 안내합니다.`);
    }
  }
  r.kept = !r.orders.length;
  if (market === "KR" && !mixed) {
    const next = nextTradingDay("KR", r.runDate, deps.env);
    if (next !== minusDays(r.runDate, -1)) r.orderDay = next;
  }
  r.orders.sort((a, b) => (a.side === b.side ? b.amount - a.amount : a.side === "sell" ? -1 : 1));

  r.intraday = intradayOn(plan);
  const dates = res.equity.map((x) => x.date);
  const held = (t: string) => (btQty.get(t) ?? 0) > 0 || (real?.get(t) ?? 0) > 0;
  if (r.intraday) {
    for (const [t, list] of Object.entries(sig?.stops ?? {})) {
      if (!held(t)) continue;
      const c = close(t);
      for (const so of list) {
        const price = Math.floor(so.below);
        if (!(price > 0) || !(so.qty > 0)) continue;
        r.sellLevels.push({ ticker: t, name: name(t), price, close: c, gap: (price / c - 1) * 100, kind: "drop", label: so.note, qty: so.qty });
      }
    }
  } else for (const c of cycleStatus(res.state, dates)) {
    if (!held(c.ticker)) continue;
    const price = c.dropUnit === "won" ? c.peak - c.sellAt : c.peak * (1 - c.sellAt / 100);
    if (!(price > 0)) continue;
    r.sellLevels.push({ ticker: c.ticker, name: name(c.ticker), price: Math.floor(price), close: c.close, gap: (price / c.close - 1) * 100, kind: "drop",
      label: c.phase === "buy" ? `하락 매도 (최고가 ${won(c.peak)} 대비 ${c.dropUnit === "won" ? won(c.sellAt) : `${c.sellAt}%`} 하락)` : `추가 매도 (최고가 대비 ${c.dropUnit === "won" ? won(c.sellAt) : `${c.sellAt}%`} 하락)` });
  }
  for (const pos of res.finalPositions) {
    const c = close(pos.ticker);
    if (st.stopLoss) { const price = pos.avgPrice * (1 - st.stopLoss); r.sellLevels.push({ ticker: pos.ticker, name: name(pos.ticker), price: Math.floor(price), close: c, gap: (price / c - 1) * 100, kind: "stop_loss", label: `손절 (평균단가 ${won(pos.avgPrice)} 대비 -${Math.round(st.stopLoss * 100)}%)` }); }
    if (st.takeProfit) { const price = pos.avgPrice * (1 + st.takeProfit); r.sellLevels.push({ ticker: pos.ticker, name: name(pos.ticker), price: Math.ceil(price), close: c, gap: (price / c - 1) * 100, kind: "take_profit", label: `익절 (평균단가 대비 +${Math.round(st.takeProfit * 100)}%)` }); }
  }

  if (r.fx && r.fx > 0 && (r.market === "US" || mixed)) for (const l of r.sellLevels) if (!mixed || marketOf(l.ticker) === "US") l.usd = Math.round((l.price / r.fx) * 100) / 100;
  if (planKind(plan) === "custom" && !builtinOfCode(plan.strategy!.code)) r.warnings.push("직접 작성한 코드 전략입니다. 코드를 고치면 운용 화면에서 다시 저장해야 반영됩니다.");
  return r;
}

export const shortDate = (d: string) => d.slice(5).replace("-", "/");
const signed = (n: number) => `${n >= 0 ? "+" : "-"}${won(Math.abs(n))}`;
const pct1 = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;
export function scoreLine(r: EveningReport): string | null {
  const s = r.scores;
  if (!s?.rows.length) return null;
  const items = s.rows.filter((x) => x.values[0] != null).slice(0, 8)
    .map((x) => `${marketOf(x.ticker) === "US" ? x.ticker : x.name} ${pct1(x.values[0]!)}`);
  return items.length ? `${s.cols[0]}: ${items.join(" · ")}` : null;
}
export const alertWarnings = (r: EveningReport) => splitNotes(r).warnings
  .map((w) => w.replace(/ \(아직 [^)]*\)/, ""))
  .slice(0, 2);

export function formatReport(r: EveningReport): string {
  const mixed = (r.markets?.length ?? 0) > 1;
  const head = `[알피] ${shortDate(r.runDate)} ${mixed ? "" : "저녁 "}· ${r.label}`;
  if (r.status === "error") return `${head}\n계산 실패: ${r.error}`;
  if (r.status === "holiday") return `${head}\n${r.noData ? "새 시세 없음, 건너뜀" : "휴장일, 건너뜀"}`;
  const lines = [head];
  const manual = r.account === "manual";
  if (r.lossStop) lines.push(`!! 손실 한도 도달 -${r.lossStop.loss.toFixed(1)}% (한도 -${r.lossStop.limit}%) → 자동 매매 멈춤`);
  if (r.accountTotal != null) lines.push(`평가액 ${won(r.accountTotal)}${r.cum ? "" : r.accountPnl != null ? ` (${signed(r.accountPnl)})` : ""}`);
  if (r.cum) lines.push(`누적 수익 ${signed(r.cum.profit)} (${r.cum.ret >= 0 ? "+" : ""}${r.cum.ret.toFixed(1)}%)`);
  const orderLine = (o: AutoOrder) => `- ${o.side === "buy" ? "매수" : "매도"} ${withCode(o.name, o.ticker)} ${o.qty}주 약 ${won(o.amount)}`;
  if (!r.orders.length) lines.push(`주문 없음${r.kept ? " (보유 유지)" : ""}`);
  else if (mixed) {
    for (const [m, title] of [["KR", "한국 장 주문"], ["US", "미국 장 주문"]] as const) {
      const os = r.orders.filter((o) => marketOf(o.ticker) === m);
      if (os.length) { lines.push(`${title}${manual ? " (직접)" : ""} ${os.length}건`); for (const o of os) lines.push(orderLine(o)); }
    }
  } else {
    lines.push(`${r.market === "US" ? "오늘 밤 미국 장 주문" : r.orderDay ? `${shortDate(r.orderDay)} 아침 주문` : "내일 아침 주문"}${manual ? " (직접)" : ""} ${r.orders.length}건`);
    for (const o of r.orders) lines.push(orderLine(o));
  }
  if (manual && r.orders.length) {
    const buy = r.orders.filter((o) => o.side === "buy").reduce((s, o) => s + o.amount, 0);
    const sell = r.orders.filter((o) => o.side === "sell").reduce((s, o) => s + o.amount, 0);
    const cash = r.accountCash ?? 0;
    if (buy > cash + sell) lines.push(`※ 현금 부족: 필요 ${won(buy)}, 가능 ${won(cash + sell)}`);
  }
  if (r.sellLevels.length) {
    lines.push(r.intraday ? `장중 매도 기준${r.market === "US" || mixed ? "" : " (시장가)"}` : "매도 기준 (종가 확인, 다음 날 매도)");
    for (const s of r.sellLevels) lines.push(`- ${withCode(s.name, s.ticker)} ${won(s.price)} ${s.kind === "take_profit" ? "이상" : "이하"}${r.intraday && s.qty ? ` ${s.qty}주` : ""} (${s.gap >= 0 ? "+" : ""}${s.gap.toFixed(1)}%)`);
  }
  const sc = scoreLine(r);
  if (sc) lines.push(sc);
  for (const w of alertWarnings(r)) lines.push(`※ ${w}`);
  return lines.join("\n");
}
