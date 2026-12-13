/**
 * 수동 계좌 대시보드용 시세·평가액 기록 (서버 전용).
 *
 *   users/<사용자>/manual-history.json
 *     prices  마지막으로 받은 종가 (보유 종목 모두, 원화)
 *     points  계좌별 하루 한 점: 평가액·예수금·주식·매입 원가·전략 평가액. 한국투자증권 계좌는 "kis"
 *     kis     마지막으로 읽은 한국투자증권 잔고 (대시보드에서 수동 계좌와 함께 보여 줌)
 *     flows   계좌별 입금·출금 (누적 수익률에서 뺌)
 *
 * 매일 저녁 계산 뒤와 화면의 "시세 새로 받기"에서 갱신. 같은 날은 한 점으로 덮어씀.
 */
import fs from "fs";
import { loadData, type DataRequest, type DataResponse } from "../data/server";
import { loadSettings } from "../settings/store";
import { isExtraKisId, isTossId, KIS_ID, OWNER_ID, userFile, writeUserFile } from "../settings/userdir";
import { kst, minusDays } from "../auto/time";
import { accountValue, loadAccounts, saveAccounts, type ManualAccount } from "./store";
import { flowIndex, type Flow } from "./returns";
import { mergeEvents, unexplained, type BrokerEvent, type PendingFlow } from "../accounts/brokerFlows";

type Env = Record<string, string | undefined>;

export interface Snapshot {
  date: string;
  total: number;
  cash: number;
  stock: number;
  /** 보유 종목 매입 원가 합 (평균단가 × 수량) */
  cost: number;
  /** 그날 저녁 계산의 전략 평가액 (전략이 있을 때) */
  strategy?: number;
  /** 기록한 시각 */
  at?: string;
}

export interface PriceBook {
  /** 받은 시각 */
  at: string;
  map: Record<string, { close: number; date: string; name?: string }>;
  /** 마지막 원/달러 환율 (미국 종목이 있을 때) */
  fx?: number;
}

/** 한국투자증권 계좌 보유 (원화로 맞춘 값) */
export interface KisPosition { ticker: string; name: string; qty: number; avgPrice: number; price: number; value: number }
export interface KisView {
  env: "real" | "mock";
  cash: number;
  total: number;
  positions: KisPosition[];
  at: string;
  /** 미국 잔고를 못 읽었을 때 등 */
  note?: string;
  /** 달러 예수금이 빠진 어림값 (총자산을 못 읽음) */
  partial?: boolean;
  usd?: { cash: number; fx: number };
}
/** 증권사에서 읽은 그대로. US 는 달러 */
export interface KisRaw {
  env: "real" | "mock";
  kr: { cash: number; total: number; holdings: { code: string; name: string; qty: number; avgPrice: number; price: number; value: number }[] };
  us?: { holdings: { code: string; name: string; qty: number; avgPrice: number; price: number; value: number }[]; totalAsset?: number; cashUsd?: number; fx?: number };
  note?: string;
  /** 달러 예수금을 못 읽었을 때 */
  cashNote?: string;
  /** 증권사 거래내역에서 받은 매매 외 기록 (토스) */
  events?: BrokerEvent[];
  /** 거래내역을 못 읽었을 때 */
  eventsNote?: string;
}

export { KIS_ID };

export interface History {
  prices: PriceBook | null;
  points: Record<string, Snapshot[]>;
  kis?: KisView | null;
  /** 더 붙인 한국투자증권 계좌의 마지막 잔고 */
  kisViews?: Record<string, KisView>;
  flows?: Record<string, Flow[]>;
  starts?: Record<string, string>;
  /** 자동 매매 계좌의 증권사 매매 외 기록 */
  events?: Record<string, BrokerEvent[]>;
  /** 확인을 기다리는 한국투자증권 평가액 차이 */
  pending?: Record<string, PendingFlow[]>;
  /** 계좌별 마지막 저녁 계산의 전략 평가액 흐름 (운용 시작부터) */
  curves?: Record<string, StrategyCurve>;
}

export interface StrategyCurve { label: string; start: string; pts: [string, number][] }

export const MAX_POINTS = 20_000;

export function loadHistory(user: string = OWNER_ID, e: Env = process.env): History {
  try {
    const j = JSON.parse(fs.readFileSync(userFile("manual-history.json", user, e), "utf8"));
    return { prices: j?.prices ?? null, points: j?.points && typeof j.points === "object" ? j.points : {}, kis: j?.kis ?? null, ...(j?.kisViews && typeof j.kisViews === "object" ? { kisViews: j.kisViews } : {}), flows: j?.flows && typeof j.flows === "object" ? j.flows : {}, starts: j?.starts && typeof j.starts === "object" ? j.starts : {}, ...(j?.events && typeof j.events === "object" ? { events: j.events } : {}), ...(j?.pending && typeof j.pending === "object" ? { pending: j.pending } : {}), ...(j?.curves && typeof j.curves === "object" ? { curves: j.curves } : {}) };
  } catch { return { prices: null, points: {}, kis: null, flows: {}, starts: {} }; }
}

export function saveCurve(user: string, acct: string, r: { status: string; label: string; curve?: { start: string; pts: [string, number][] } }, e: Env = process.env): void {
  if (r.status !== "ok" || !r.curve?.pts.length) return;
  const h = loadHistory(user, e);
  saveHistory({ ...h, curves: { ...(h.curves ?? {}), [acct]: { label: r.label, ...r.curve } } }, user, e);
}

export const kisViewIn = (h: History, acct: string = KIS_ID): KisView | null => (acct === KIS_ID ? h.kis ?? null : h.kisViews?.[acct] ?? null);

export function withKisView(h: History, acct: string, v: KisView): History {
  return acct === KIS_ID ? { ...h, kis: v } : { ...h, kisViews: { ...(h.kisViews ?? {}), [acct]: v } };
}

export function saveHistory(h: History, user: string = OWNER_ID, e: Env = process.env) {
  writeUserFile("manual-history.json", JSON.stringify(h), user, e);
}

/** 계좌 하나의 지금 모습 (가격을 모르는 종목은 평균단가) */
export function snapshotOf(a: ManualAccount, date: string, prices: PriceBook | null, strategy?: number, at?: string): Snapshot {
  const px = (t: string) => prices?.map[t]?.close;
  const total = accountValue(a, px);
  const cost = a.positions.reduce((s, p) => s + p.qty * p.avgPrice, 0);
  return { date, total: Math.round(total), cash: Math.round(a.cash), stock: Math.round(total - a.cash), cost: Math.round(cost), ...(strategy != null ? { strategy: Math.round(strategy) } : {}), ...(at ? { at } : {}) };
}

/** 점 하나 넣기 (같은 날은 바꿈, 날짜순) */
export function addSnapshot(list: Snapshot[], s: Snapshot): Snapshot[] {
  const prev = list.find((x) => x.date === s.date);
  const merged = prev?.strategy != null && s.strategy == null ? { ...s, strategy: prev.strategy } : s;
  return [...list.filter((x) => x.date !== s.date), merged].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_POINTS);
}

/** 보유 종목 종가 받기 (최근 3주 중 마지막 종가) */
export async function fetchPrices(tickers: string[], e: Env = process.env, load: (q: DataRequest) => Promise<DataResponse> = loadData, now = Date.now()): Promise<PriceBook> {
  const map: PriceBook["map"] = {};
  if (tickers.length) {
    const def = loadSettings(e).backtest;
    const source = def.source === "kis" ? "naver" : def.source;
    const today = kst(now).date;
    const d = await load({ source, start: minusDays(today, 21), end: today, tickers, dividends: false, indices: false });
    for (const t of tickers) {
      const b = d.data[t]?.at(-1);
      if (b && b.close > 0) map[t] = { close: b.close, date: b.date, ...(d.names[t] ? { name: d.names[t] } : {}) };
    }
    const fx = d.fx?.at(-1)?.close;
    if (fx && fx > 0) return { at: new Date(now).toISOString(), map, fx };
  }
  return { at: new Date(now).toISOString(), map };
}

/**
 * 장이 닫혀 있을 때 마지막 정규장 날짜 (장중이면 null). 휴장일은 모름 → 그날 종가가 없어 증권사 값을 그대로 씀.
 * 실서버(2026-12-13 일요일): 연금저축 계좌 잔고 조회가 금요일 종가(110,770)가 아닌 107,495 를 줌.
 */
export function lastKrSession(now: number): string | null {
  const k = kst(now);
  const weekday = k.dow >= 1 && k.dow <= 5;
  if (weekday && k.hm >= "09:00" && k.hm < "15:40") return null;
  if (weekday && k.hm >= "15:40") return k.date;
  let d = k.date;
  for (let i = 0; i < 7; i++) {
    d = minusDays(d, 1);
    const dow = new Date(d + "T00:00:00Z").getUTCDay();
    if (dow >= 1 && dow <= 5) return d;
  }
  return null;
}

/** 장이 닫힌 뒤(session 다음 날~오늘 전) 기록한 점은 보유·가격이 지금과 같아야 하므로 주식 평가액을 지금 값으로 맞춤 */
export function settleClosed(list: Snapshot[], session: string | null, today: string, stock: number): Snapshot[] {
  if (!session) return list;
  return list.map((p) => (p.date > session && p.date < today && p.stock !== stock ? { ...p, stock, total: p.cash + stock } : p));
}

/** 한국투자증권 잔고를 원화로 (미국 보유는 받은 원화 종가, 없으면 달러 × 환율) */
export function kisViewOf(raw: KisRaw, prices: PriceBook | null, now: number): KisView {
  const session = lastKrSession(now);
  let krFix = 0;
  const positions: KisPosition[] = raw.kr.holdings.map((h) => {
    const kisValue = h.value || h.qty * h.price;
    const book = prices?.map[h.code];
    if (!session || !book || !(book.close > 0) || book.date !== session || book.close === h.price) return { ticker: h.code, name: h.name, qty: h.qty, avgPrice: h.avgPrice, price: h.price, value: kisValue };
    const value = h.qty * book.close;
    krFix += value - kisValue;
    return { ticker: h.code, name: h.name, qty: h.qty, avgPrice: h.avgPrice, price: book.close, value };
  });
  let note = [raw.note, raw.cashNote].filter(Boolean).join(" ") || undefined;
  const fx = raw.us?.fx && raw.us.fx > 0 ? raw.us.fx : prices?.fx;
  let usValue = 0;
  for (const h of raw.us?.holdings ?? []) {
    const krw = prices?.map[h.code]?.close ?? (fx ? h.price * fx : NaN);
    if (!(krw > 0) || !fx) { note = [note, `${h.name || h.code} 은(는) 환율을 몰라 평가에서 뺐습니다.`].filter(Boolean).join(" "); continue; }
    const value = h.qty * krw;
    usValue += value;
    positions.push({ ticker: h.code, name: h.name, qty: h.qty, avgPrice: h.avgPrice * fx, price: krw, value });
  }
  // 평가액 = 국내 총평가(원화 예수금 포함) + 미국 주식 + 달러 예수금 (모두 원화).
  // 실서버(모의) 확인: 매수가능금액의 주문 가능 외화는 실제 달러 예수금과 맞았고,
  // 증권사 "총자산" 조회값(CTRP6504R)은 실제보다 크게 나와 쓰지 않음.
  // 달러 예수금을 못 읽은 날은 달러가 빠진 어림값 → partial (자동 매매 손익에 안 씀)
  const usCashKrw = raw.us?.cashUsd != null && fx ? raw.us.cashUsd * fx : 0;
  const partial = raw.cashNote != null || (raw.us?.cashUsd != null && raw.us.cashUsd > 0 && !fx);
  if (partial && !raw.cashNote) note = [note, "환율을 몰라 달러 예수금을 뺐습니다."].filter(Boolean).join(" ");
  const total = raw.kr.total + krFix + usValue + usCashKrw;
  const stock = positions.reduce((a, p) => a + p.value, 0);
  return { env: raw.env, cash: Math.max(0, Math.round(total - stock)), total: Math.round(total), positions, at: new Date(now).toISOString(), ...(note ? { note } : {}), ...(partial ? { partial } : {}), ...(raw.us?.cashUsd != null && fx ? { usd: { cash: raw.us.cashUsd, fx } } : {}) };
}

export const MAX_PENDING = 50;

/** 새 잔고를 저장. 한국투자증권은 지난 잔고와 비교해 설명 안 되는 차이를 확인 후보로 남김 (토스는 거래내역을 받으므로 안 함) */
export function storeKisView(h: History, acct: string, view: KisView, now = Date.now()): History {
  const prev = kisViewIn(h, acct);
  let out = withKisView(h, acct, view);
  if (prev && !isTossId(acct)) {
    const u = unexplained(prev, view);
    if (u && Math.abs(u.amount) > u.tolerance) {
      const p: PendingFlow = { id: flowId(), date: kst(now).date, at: view.at, from: prev.at, amount: u.amount };
      out = { ...out, pending: { ...(out.pending ?? {}), [acct]: [...(out.pending?.[acct] ?? []), p].slice(-MAX_PENDING) } };
    }
  }
  return out;
}

/** 증권사 거래내역을 합침 (입출금은 누적 수익률 입출금으로). 앱 첫 기록 전 날짜는 넣지 않음 */
export function storeEvents(h: History, acct: string, incoming: BrokerEvent[], now = Date.now()): { history: History; added: BrokerEvent[] } {
  const since = (h.points[acct] ?? []).map((p) => p.date).sort()[0] ?? kst(now).date;
  const r = mergeEvents(h.events?.[acct] ?? [], h.flows?.[acct] ?? [], incoming, since, flowId);
  if (!r.added.length) return { history: h, added: [] };
  return { history: { ...h, events: { ...(h.events ?? {}), [acct]: r.events }, flows: { ...(h.flows ?? {}), [acct]: r.flows.slice(-MAX_FLOWS) } }, added: r.added };
}

/** 확인 후보 처리: flow 는 입출금으로 넣기, income 은 배당·이자 등 수익으로 기록만, ignore 는 지우기 */
export function resolvePending(user: string, acct: string, id: string, as: "flow" | "income" | "ignore", e: Env = process.env): Flow | null {
  const h = loadHistory(user, e);
  const p = (h.pending?.[acct] ?? []).find((x) => x.id === id);
  if (!p) throw new Error("그 확인 항목을 찾지 못했습니다.");
  const pending = { ...(h.pending ?? {}), [acct]: (h.pending?.[acct] ?? []).filter((x) => x.id !== id) };
  let next: History = { ...h, pending };
  let flow: Flow | null = null;
  if (as === "flow") {
    flow = { id: flowId(), date: p.date, amount: p.amount, at: p.at, note: p.amount > 0 ? "입금 (잔고 차이)" : "출금 (잔고 차이)", src: `est:${p.id}` };
    next = { ...next, flows: { ...(next.flows ?? {}), [acct]: withFlow(next.flows?.[acct] ?? [], flow) } };
  } else if (as === "income") {
    const ev: BrokerEvent = { key: `est:${p.id}`, date: p.date, at: p.at, type: "INCOME", amount: p.amount, currency: "KRW", raw: p.amount };
    next = { ...next, events: { ...(next.events ?? {}), [acct]: [...(next.events?.[acct] ?? []), ev].sort((a, b) => a.at.localeCompare(b.at)) } };
  }
  saveHistory(next, user, e);
  return flow;
}

/**
 * 시세를 새로 받아 모든 계좌의 오늘 점을 기록. strategy 는 계좌별 그날 전략 평가액 (저녁 계산에서).
 * kis 를 주면 자동 매매 계좌(id → 잔고 읽기)들의 잔고도 읽어 함께 기록 (못 읽으면 경고만).
 * 시세를 못 받으면 예전 시세(없으면 평균단가)로 기록하고 오류를 그대로 던지지 않음 → 돌려주는 warnings 에
 */
export async function refreshHistory(user: string, opts: { e?: Env; load?: (q: DataRequest) => Promise<DataResponse>; now?: number; strategy?: Record<string, number | undefined>; kis?: Record<string, () => Promise<KisRaw | null>> } = {}): Promise<{ history: History; warnings: string[] }> {
  const e = opts.e ?? process.env;
  const now = opts.now ?? Date.now();
  const accounts = loadAccounts(user, e);
  const h = loadHistory(user, e);
  const warnings: string[] = [];
  const raws: [string, KisRaw][] = [];
  const kisIds = Object.keys(opts.kis ?? {});
  for (const id of kisIds) {
    try { const r = await opts.kis![id](); if (r) raws.push([id, r]); }
    catch (err) { warnings.push(`${isTossId(id) ? "토스증권" : "한국투자증권"}${kisIds.length > 1 ? `(${id})` : ""} 잔고를 읽지 못했습니다: ${(err as Error).message}`); }
  }
  const tickers = [...new Set([...accounts.flatMap((a) => a.positions.map((p) => p.ticker)), ...raws.flatMap(([, r]) => [...r.kr.holdings, ...(r.us?.holdings ?? [])].map((x) => x.code))])];
  try {
    const fresh = await fetchPrices(tickers, e, opts.load, now);
    h.prices = { at: fresh.at, map: { ...(h.prices?.map ?? {}), ...fresh.map }, ...(fresh.fx ?? h.prices?.fx ? { fx: fresh.fx ?? h.prices?.fx } : {}) };
    const miss = [...new Set(accounts.flatMap((a) => a.positions.map((p) => p.ticker)))].filter((t) => !fresh.map[t]);
    if (miss.length) warnings.push(`시세를 못 받은 종목은 평균단가로 계산했습니다: ${miss.slice(0, 5).join(", ")}${miss.length > 5 ? " 외" : ""}`);
  } catch (err) {
    warnings.push(`시세를 받지 못해 ${h.prices ? "지난번 시세" : "평균단가"}로 계산했습니다: ${(err as Error).message}`);
  }
  const date = kst(now).date;
  const at = new Date(now).toISOString();
  const ids = new Set([...accounts.map((a) => a.id), KIS_ID]);
  const points: History["points"] = {};
  for (const [k, v] of Object.entries(h.points)) if (ids.has(k) || isExtraKisId(k)) points[k] = v;
  const flows: NonNullable<History["flows"]> = {};
  for (const [k, v] of Object.entries(h.flows ?? {})) if (ids.has(k) || isExtraKisId(k)) flows[k] = v;
  h.flows = flows;
  for (const a of accounts) points[a.id] = addSnapshot(points[a.id] ?? [], snapshotOf(a, date, h.prices, opts.strategy?.[a.id], at));
  for (const [id, raw] of raws) {
    const k = kisViewOf(raw, h.prices, now);
    Object.assign(h, storeKisView(h, id, k, now));
    if (raw.events?.length) Object.assign(h, storeEvents(h, id, raw.events, now).history);
    if (raw.eventsNote) warnings.push(raw.eventsNote);
    const stock = k.positions.reduce((a, p) => a + p.value, 0);
    const list = raw.us?.holdings.length ? points[id] ?? [] : settleClosed(points[id] ?? [], lastKrSession(now), date, Math.round(stock));
    points[id] = addSnapshot(list, { date, total: k.total, cash: k.cash, stock: Math.round(stock), cost: Math.round(k.positions.reduce((a, p) => a + p.qty * p.avgPrice, 0)), ...(opts.strategy?.[id] != null ? { strategy: Math.round(opts.strategy[id]!) } : {}), at });
  }
  h.points = points;
  saveHistory(h, user, e);
  return { history: h, warnings };
}

export const MAX_FLOWS = 20_000;

const flowId = () => Math.random().toString(36).slice(2, 10);

function makeFlow(x: { date: string; amount: number; note?: string; auto?: boolean; cash?: boolean }, now: number, id = flowId()): Flow {
  const amount = Math.round(Number(x.amount));
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 100_000_000_000) throw new Error("금액을 넣으세요 (입금은 +, 출금은 −).");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date)) throw new Error("날짜 형식이 맞지 않습니다.");
  const today = kst(now).date;
  if (x.date > today) throw new Error("앞으로의 날짜는 넣을 수 없습니다.");
  const at = x.date < today ? `${minusDays(x.date, 1)}T15:00:00.000Z` : new Date(now).toISOString();
  const note = String(x.note ?? "").trim().slice(0, 40);
  return { id, date: x.date, amount, at, ...(note ? { note } : {}), ...(x.auto ? { auto: true } : {}), ...(x.cash ? { cash: true } : {}) };
}

const withFlow = (list: Flow[], f: Flow) => [...list, f].sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_FLOWS);

/** 지난 날짜로 넣은 입출금: 그 뒤 기록에도 그 돈이 있었던 것으로 고침 */
function shiftPoints(list: Snapshot[], f: Pick<Flow, "date" | "at">, amount: number): Snapshot[] {
  const ps = [...list].sort((a, b) => a.date.localeCompare(b.date));
  const i = flowIndex(ps, f);
  return i < 0 ? ps : ps.map((p, k) => (k >= i ? { ...p, total: p.total + amount, cash: p.cash + amount } : p));
}

/** 입금·출금 넣기 (예수금은 건드리지 않음). 지난 날짜는 그날 기록 전에 한 것으로 본다 */
export function addFlow(user: string, accountId: string, x: { date: string; amount: number; note?: string; auto?: boolean }, e: Env = process.env, now = Date.now()): Flow {
  const f = makeFlow(x, now);
  const h = loadHistory(user, e);
  saveHistory({ ...h, flows: { ...(h.flows ?? {}), [accountId]: withFlow(h.flows?.[accountId] ?? [], f) } }, user, e);
  return f;
}

/**
 * 화면에서 넣는 입금·출금 (id 를 주면 고치기). 수동 계좌는 예수금에도 더하고,
 * 그 뒤 기록과 오늘 기록을 고쳐 누적 수익률이 흔들리지 않게 한다.
 */
export function putFlow(user: string, accountId: string, x: { date: string; amount: number; note?: string }, id?: string, e: Env = process.env, now = Date.now()): { flow: Flow; account: ManualAccount | null } {
  const h = loadHistory(user, e);
  const old = id ? (h.flows?.[accountId] ?? []).find((f) => f.id === id) : undefined;
  if (id && !old) throw new Error("그 입출금 기록을 찾지 못했습니다.");
  const accounts = loadAccounts(user, e);
  const ai = accounts.findIndex((a) => a.id === accountId);
  const useCash = old ? !!old.cash && ai >= 0 : ai >= 0;
  const f = makeFlow({ ...x, cash: useCash }, now, old?.id);
  const left = (h.flows?.[accountId] ?? []).filter((g) => g.id !== id);
  let account: ManualAccount | null = null;
  if (useCash) {
    let points = h.points[accountId] ?? [];
    let cash = accounts[ai].cash;
    if (old) { cash -= old.amount; points = shiftPoints(points, old, -old.amount); }
    cash += f.amount;
    if (cash < 0) throw new Error(`예수금(${Math.round(cash - f.amount).toLocaleString("ko-KR")}원)보다 많이 출금할 수 없습니다.`);
    points = shiftPoints(points, f, f.amount);
    account = { ...accounts[ai], cash, updatedAt: new Date(now).toISOString() };
    accounts[ai] = account;
    saveAccounts(accounts, user, e);
    h.points = { ...h.points, [accountId]: todayPoint(points, account, h.prices, now) };
  }
  saveHistory({ ...h, flows: { ...(h.flows ?? {}), [accountId]: withFlow(left, f) } }, user, e);
  return { flow: f, account };
}

/** 기록이 있는 계좌의 오늘 점을 지금 계좌로 바꿈 */
function todayPoint(list: Snapshot[], a: ManualAccount, prices: PriceBook | null, now: number): Snapshot[] {
  if (!list.length) return list;
  const date = kst(now).date;
  return addSnapshot(list, snapshotOf(a, date, prices, list.find((p) => p.date === date)?.strategy, new Date(now).toISOString()));
}

export function deleteFlow(user: string, id: string, e: Env = process.env, now = Date.now()): ManualAccount | null {
  const h = loadHistory(user, e);
  const owner = Object.keys(h.flows ?? {}).find((k) => h.flows![k].some((f) => f.id === id));
  if (!owner) throw new Error("그 입출금 기록을 찾지 못했습니다.");
  const f = h.flows![owner].find((g) => g.id === id)!;
  let account: ManualAccount | null = null;
  const accounts = f.cash ? loadAccounts(user, e) : [];
  const ai = accounts.findIndex((a) => a.id === owner);
  if (ai >= 0) {
    const cash = accounts[ai].cash - f.amount;
    if (cash < 0) throw new Error("이 입금을 지우면 예수금이 0보다 작아집니다. 그 돈으로 산 체결을 먼저 고치세요.");
    account = { ...accounts[ai], cash, updatedAt: new Date(now).toISOString() };
    accounts[ai] = account;
    saveAccounts(accounts, user, e);
    h.points = { ...h.points, [owner]: todayPoint(shiftPoints(h.points[owner] ?? [], f, -f.amount), account, h.prices, now) };
  }
  saveHistory({ ...h, flows: { ...h.flows, [owner]: h.flows![owner].filter((g) => g.id !== id) } }, user, e);
  return account;
}

/**
 * 수동 계좌를 고쳐 평가액이 달라지면 그 차이를 입출금으로 남기고 오늘 기록도 고친 값으로 바꾼다.
 * 기록이 아직 없는 계좌는 첫 기록이 출발점이라 남기지 않음.
 */
export function recordEdit(user: string, prev: ManualAccount, next: ManualAccount, e: Env = process.env, now = Date.now()): Flow | null {
  const h = loadHistory(user, e);
  const list = h.points[next.id] ?? [];
  if (!list.length) return null;
  const px = (t: string) => h.prices?.map[t]?.close;
  const diff = Math.round(accountValue(next, px) - accountValue(prev, px));
  const date = kst(now).date;
  const at = new Date(now).toISOString();
  const strategy = list.find((p) => p.date === date)?.strategy;
  const points = { ...h.points, [next.id]: addSnapshot(list, snapshotOf(next, date, h.prices, strategy, at)) };
  saveHistory({ ...h, points }, user, e);
  if (diff === 0) return null;
  return addFlow(user, next.id, { date, amount: diff, note: "계좌 고침", auto: true }, e, now - 1);
}

/** 입출금이 아닌 돈(배당·이자·비용)을 수동 계좌 예수금에 더하고, 그날부터의 기록도 같은 돈만큼 옮김 */
export function moveCash(user: string, accountId: string, date: string, amount: number, e: Env = process.env, now = Date.now()): ManualAccount {
  const accounts = loadAccounts(user, e);
  const ai = accounts.findIndex((a) => a.id === accountId);
  if (ai < 0) throw new Error("그 계좌를 찾지 못했습니다.");
  const cash = Math.round(accounts[ai].cash + amount);
  if (cash < 0) throw new Error(`예수금(${Math.round(accounts[ai].cash).toLocaleString("ko-KR")}원)이 모자랍니다.`);
  const account = { ...accounts[ai], cash, updatedAt: new Date(now).toISOString() };
  accounts[ai] = account;
  saveAccounts(accounts, user, e);
  const h = loadHistory(user, e);
  const at = date < kst(now).date ? `${minusDays(date, 1)}T15:00:00.000Z` : new Date(now).toISOString();
  h.points = { ...h.points, [accountId]: todayPoint(shiftPoints(h.points[accountId] ?? [], { date, at }, Math.round(amount)), account, h.prices, now) };
  saveHistory(h, user, e);
  return account;
}

export function setReturnStart(user: string, accountId: string, date: string | null, e: Env = process.env): Record<string, string> {
  if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("날짜 형식이 아닙니다 (예: 2026-11-20).");
  const h = loadHistory(user, e);
  const starts = { ...(h.starts ?? {}) };
  if (date) starts[accountId] = date; else delete starts[accountId];
  saveHistory({ ...h, starts }, user, e);
  return starts;
}
