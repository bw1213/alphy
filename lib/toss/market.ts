/** 토스증권 시장 정보 (현재가·일봉·장 운영·종목 목록). 계좌 없이 토큰만 있으면 됨 */
import type { Bar } from "../engine/types";
import type { StockEntry } from "../stocks/master";
import type { Market, MarketData, MarketDay } from "../market/provider";
import { applySplits, detectSplits } from "../kis/market";
import type { TossClient } from "./client";
import { tossQuote } from "./trading";

const num = (s: unknown) => Number(String(s ?? "0").replace(/,/g, "")) || 0;
const PAGE = 200;
const MAX_PAGES = 60;

interface Candle { timestamp: string; openPrice: string; highPrice: string; lowPrice: string; closePrice: string; volume: string }
interface CandlePage { candles: Candle[]; nextBefore: string | null }

const NY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const nyParts = (ms: number) => Object.fromEntries(NY.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));

/** 시각 → 그 시장 날짜 */
export function marketDate(ts: string, market: Market): string {
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return "";
  if (market === "KR") return new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
  const p = nyParts(ms);
  return `${p.year}-${p.month}-${p.day}`;
}

/** 시각 → 그 시장 HH:MM */
export function marketTime(ts: string, market: Market): string {
  const ms = Date.parse(ts);
  if (market === "KR") return new Date(ms + 9 * 3600_000).toISOString().slice(11, 16);
  const p = nyParts(ms);
  return `${p.hour}:${p.minute}`;
}

export function parseCandles(rows: Candle[] | undefined, market: Market): Bar[] {
  const by = new Map<string, Bar>();
  for (const c of rows ?? []) {
    const date = marketDate(c.timestamp, market);
    const close = num(c.closePrice);
    if (!date || !(close > 0)) continue;
    const or = (v: string) => num(v) || close;
    by.set(date, { date, open: or(c.openPrice), high: or(c.highPrice), low: or(c.lowPrice), close, volume: num(c.volume) });
  }
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** 최신 봉부터 200개씩 과거로 넘기며 start 까지 */
async function candles(c: TossClient, path: string, query: Record<string, string>, market: Market, start: string, end: string): Promise<Bar[]> {
  const out = new Map<string, Bar>();
  let before: string | undefined = `${end}T23:59:59${market === "KR" ? "+09:00" : "-04:00"}`;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r: CandlePage = await c.call({ method: "GET", path, query: { ...query, interval: "1d", count: String(PAGE), before } });
    const bars = parseCandles(r?.candles, market);
    for (const b of bars) out.set(b.date, b);
    if (!bars.length || !r?.nextBefore || bars[0].date <= start) break;
    before = r.nextBefore;
  }
  return [...out.values()].filter((b) => b.date >= start && b.date <= end).sort((a, b) => a.date.localeCompare(b.date));
}

const stockDaily = (c: TossClient, symbol: string, start: string, end: string, market: Market, adjusted: boolean) =>
  candles(c, "/api/v1/candles", { symbol, adjusted: String(adjusted) }, market, start, end);

interface Session { startTime: string; endTime: string }
interface KrDay { date: string; integrated?: { regularMarket?: Session | null } | null }
interface UsDay { date: string; regularMarket?: Session | null }
interface CalendarReply<T> { today: T; previousBusinessDay: T; nextBusinessDay: T }

const NORMAL = { KR: { open: "09:00", close: "15:30" }, US: { open: "09:30", close: "16:00" } } as const;

export function toMarketDay(market: Market, d: KrDay | UsDay): MarketDay {
  const reg = market === "KR" ? (d as KrDay).integrated?.regularMarket : (d as UsDay).regularMarket;
  if (!reg) return { date: d.date, open: false };
  const openAt = marketTime(reg.startTime, market), closeAt = marketTime(reg.endTime, market);
  return {
    date: d.date, open: true, timed: true,
    ...(openAt > NORMAL[market].open ? { openAt } : {}),
    ...(closeAt !== NORMAL[market].close ? { closeAt } : {}),
  };
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const weekend = (d: string) => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w === 0 || w === 6; };
const CAL_DAYS = 21;

/** 토스는 한 번에 전일·당일·익일만 줘서, 앞으로 3주의 평일을 하루씩 물어봄 */
async function tossCalendar(c: TossClient, market: Market, from: string): Promise<MarketDay[]> {
  const out: MarketDay[] = [];
  for (let i = 0; i < CAL_DAYS; i++) {
    const d = addDays(from, i);
    if (weekend(d)) continue;
    const r = await c.call<CalendarReply<KrDay | UsDay>>({ method: "GET", path: `/api/v1/market-calendar/${market}`, query: { date: d } });
    if (!r?.today?.date) throw new Error("장 운영 정보가 비었습니다");
    out.push(r.today.date === d ? toMarketDay(market, r.today) : { date: d, open: false });
  }
  return out;
}

const KIND: Record<string, string> = {
  STOCK: "주식", ETF: "ETF", FOREIGN_ETF: "ETF", ETN: "ETN", REIT: "리츠", INFRASTRUCTURE_FUND: "인프라", DEPOSITARY_RECEIPT: "DR", FOREIGN_STOCK: "외국주",
};

interface Listed { symbol: string; name: string; securityType: string }

export function parseListed(rows: Listed[] | undefined, market: string): StockEntry[] {
  const us = !["KOSPI", "KOSDAQ"].includes(market);
  return (rows ?? []).flatMap((r) => {
    const type = KIND[r.securityType];
    if (!type || !r.symbol || !r.name?.trim()) return [];
    return [{ code: r.symbol.toUpperCase(), name: r.name.trim(), market, type: us && type !== "ETF" ? "주식" : type }];
  });
}

async function tossStocks(c: TossClient, market: string): Promise<StockEntry[]> {
  const rows = parseListed(await c.call<Listed[]>({ method: "GET", path: "/api/v1/stocks/all", query: { market } }), market);
  if (rows.length < 100) throw new Error(`${market}: 종목이 너무 적습니다(${rows.length})`);
  // KOSPI 목록에 ETF 가 안 들어 있으면 검색에서 ETF 가 빠지므로 쓰지 않음
  if (market === "KOSPI" && rows.filter((r) => r.type === "ETF").length < 100) throw new Error("KOSPI 목록에 ETF 가 없습니다");
  return rows;
}

export function tossMarket(c: TossClient): MarketData {
  return {
    id: "toss",
    label: "토스증권",
    quote: (code) => tossQuote(c, code),
    dayVolume: async (code, date) => {
      const r = await c.call<CandlePage>({ method: "GET", path: "/api/v1/candles", query: { symbol: code, interval: "1d", count: "1" } });
      const b = parseCandles(r?.candles, "KR").at(-1);
      return b && b.date === date ? b.volume : 0;
    },
    daily: (code, start, end) => code === "KOSPI"
      ? candles(c, "/api/v1/market-indicators/KOSPI/candles", {}, "KR", start, end)
      : stockDaily(c, code, start, end, "KR", true),
    usDaily: async (ticker, start, end) => {
      const raw = await stockDaily(c, ticker, start, end, "US", false);
      const adj = await stockDaily(c, ticker, start, end, "US", true);
      return applySplits(raw, detectSplits(raw, adj));
    },
    calendar: (market, from) => tossCalendar(c, market, from),
    stocks: (market) => tossStocks(c, market),
  };
}
