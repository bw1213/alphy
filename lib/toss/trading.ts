/** 토스증권 잔고·주문·시세 (서버 전용). 국내·미국을 같은 API로, 금액은 각 거래 통화 기준 */
import type { TossClient } from "./client";
import type { Balance, Holding, OrderRequest, OrderResult } from "../kis/trading";
import type { DayOrder } from "../kis/orders";

export type TossMarket = "KR" | "US";

const num = (s: unknown) => Number(String(s ?? "0").replace(/,/g, "")) || 0;

interface HoldingsItem {
  symbol: string; name: string; marketCountry: string; currency: string; quantity: string; lastPrice: string; averagePurchasePrice: string;
  marketValue?: { amount?: string; purchaseAmount?: string }; profitLoss?: { amount?: string; rate?: string };
}

interface TossOrder {
  orderId: string; symbol: string; side: string; orderType: string; status: string; price: string | null; quantity: string;
  orderedAt: string; canceledAt?: string | null;
  execution?: { filledQuantity?: string; averageFilledPrice?: string | null };
}

export function parseHoldings(items: HoldingsItem[], market: TossMarket): Holding[] {
  return items
    .filter((r) => (market === "US" ? r.marketCountry === "US" : r.marketCountry !== "US") && num(r.quantity) > 0)
    .map((r) => {
      const qty = num(r.quantity), price = num(r.lastPrice), avg = num(r.averagePurchasePrice);
      const value = num(r.marketValue?.amount) || qty * price;
      return { code: r.symbol, name: r.name ?? "", qty, avgPrice: avg, price, value, pnl: num(r.profitLoss?.amount) || value - qty * avg, pnlRate: num(r.profitLoss?.rate) * 100 };
    });
}

export async function tossHoldings(c: TossClient, account: string): Promise<HoldingsItem[]> {
  const r = await c.call<{ items?: HoldingsItem[] }>({ method: "GET", path: "/api/v1/holdings", account });
  return r?.items ?? [];
}

/** 현금 매수 가능 금액 (원: 정수, 달러: 소수) */
export async function tossCash(c: TossClient, account: string, currency: "KRW" | "USD"): Promise<number> {
  const r = await c.call<{ cashBuyingPower: string }>({ method: "GET", path: "/api/v1/buying-power", query: { currency }, account });
  return num(r?.cashBuyingPower);
}

export async function tossSellable(c: TossClient, account: string, symbol: string): Promise<number> {
  const r = await c.call<{ sellableQuantity: string }>({ method: "GET", path: "/api/v1/sellable-quantity", query: { symbol }, account });
  return num(r?.sellableQuantity);
}

/** 잔고. 국내는 원화(예수금=원화 매수 가능 금액), 미국은 달러(총평가액 0, 따로 원화 환산) */
export async function tossBalance(c: TossClient, account: string, market: TossMarket): Promise<Balance> {
  const holdings = parseHoldings(await tossHoldings(c, account), market);
  const stockValue = holdings.reduce((a, h) => a + h.value, 0);
  const pnl = holdings.reduce((a, h) => a + h.pnl, 0);
  if (market === "US") return { env: "real", holdings, cash: 0, stockValue, totalValue: 0, pnl };
  const cash = await tossCash(c, account, "KRW");
  return { env: "real", holdings, cash, stockValue, totalValue: stockValue + cash, pnl };
}

export async function tossQuote(c: TossClient, symbol: string): Promise<number> {
  const r = await c.call<{ symbol: string; lastPrice: string }[]>({ method: "GET", path: "/api/v1/prices", query: { symbols: symbol } });
  const p = num(r?.find((x) => x.symbol === symbol)?.lastPrice ?? r?.[0]?.lastPrice);
  if (!(p > 0)) throw new Error(`${symbol} 현재가를 읽지 못했습니다`);
  return p;
}

/** 달러→원 환율 (참고용, 1분마다 바뀜) */
export async function tossFx(c: TossClient): Promise<number> {
  const r = await c.call<{ rate?: string; midRate?: string }>({ method: "GET", path: "/api/v1/exchange-rate", query: { baseCurrency: "USD", quoteCurrency: "KRW" } });
  return num(r?.midRate) || num(r?.rate);
}

/** 미국 가격 단위: $1 이상 0.01, 미만 0.0001 */
export const usdTick = (p: number) => (p >= 1 ? Math.round(p * 100) / 100 : Math.round(p * 10000) / 10000);

export function tossOrderBody(o: OrderRequest, market: TossMarket, clientOrderId?: string): Record<string, unknown> {
  if (!Number.isInteger(o.qty) || o.qty < 1) throw new Error("수량은 1 이상 정수입니다");
  const limit = o.type === "limit";
  if (limit && !(Number(o.price) > 0)) throw new Error("지정가 주문은 가격이 필요합니다");
  const price = limit ? (market === "US" ? usdTick(Number(o.price)).toString() : String(Math.round(Number(o.price)))) : undefined;
  return {
    ...(clientOrderId ? { clientOrderId } : {}),
    symbol: o.code, side: o.side === "buy" ? "BUY" : "SELL", orderType: limit ? "LIMIT" : "MARKET",
    quantity: String(o.qty), ...(price ? { price } : {}),
  };
}

export async function tossPlace(c: TossClient, account: string, o: OrderRequest, market: TossMarket): Promise<OrderResult> {
  const clientOrderId = `alphy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const r = await c.call<{ orderId: string }>({ method: "POST", path: "/api/v1/orders", body: tossOrderBody(o, market, clientOrderId), account });
  if (!r?.orderId) throw new Error("주문번호를 받지 못했습니다");
  return { env: "real", orderNo: r.orderId, orderTime: new Date().toISOString(), message: "주문 접수" };
}

export async function tossCancel(c: TossClient, account: string, orderId: string): Promise<string> {
  const r = await c.call<{ orderId: string }>({ method: "POST", path: `/api/v1/orders/${encodeURIComponent(orderId)}/cancel`, body: {}, account });
  return r?.orderId ?? "";
}

const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const CANCELLED = new Set(["CANCELED", "REJECTED", "REPLACED"]);
const isUs = (symbol: string) => !/^[0-9][0-9A-Z]{5}$/.test(symbol);

export function parseTossOrders(rows: TossOrder[]): DayOrder[] {
  return rows
    .filter((r) => r?.orderId && !["CANCEL_REJECTED", "REPLACE_REJECTED"].includes(r.status))
    .map((r) => {
      const qty = num(r.quantity), filled = num(r.execution?.filledQuantity);
      const cancelled = CANCELLED.has(r.status);
      return {
        orderNo: r.orderId, orgNo: "", code: r.symbol, name: "",
        side: r.side === "SELL" ? "sell" as const : "buy" as const,
        qty, filledQty: filled, openQty: cancelled || r.status === "FILLED" ? 0 : Math.max(0, qty - filled),
        avgPrice: num(r.execution?.averageFilledPrice), price: num(r.price),
        time: String(r.orderedAt ?? "").slice(11, 19).replace(/:/g, ""), cancelled,
      };
    });
}

/** 그날(한국 날짜) 주문. 대기 중 주문은 전부, 끝난 주문은 그날 것만 */
export async function tossDayOrders(c: TossClient, account: string, date: string, market: TossMarket): Promise<DayOrder[]> {
  const open = await c.call<{ orders: TossOrder[] }>({ method: "GET", path: "/api/v1/orders", query: { status: "OPEN" }, account });
  // 미국 장은 한국 시간으로 자정을 넘기므로 앞뒤 하루를 함께 봄
  const from = market === "US" ? shift(date, -1) : date, to = market === "US" ? shift(date, 1) : date;
  const closed: TossOrder[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await c.call<{ orders: TossOrder[]; nextCursor: string | null; hasNext: boolean }>({ method: "GET", path: "/api/v1/orders", query: { status: "CLOSED", from, to, limit: "100", cursor }, account });
    closed.push(...(r?.orders ?? []));
    if (!r?.hasNext || !r.nextCursor) break;
    cursor = r.nextCursor;
  }
  const seen = new Set<string>();
  const rows = [...(open?.orders ?? []), ...closed].filter((o) => !seen.has(o.orderId) && seen.add(o.orderId));
  return parseTossOrders(rows.filter((o) => (market === "US") === isUs(o.symbol)));
}
