/** 한국투자증권 계좌 ("kis" 또는 "kis-xxxx") */
import { getClient, type KisClient } from "../kis/client";
import { tradeCredentialsFor } from "../kis/access";
import { credentialsFor, tradeEnv } from "../kis/config";
import { kisEnvFor } from "../kis/userkeys";
import { kisMarket } from "../kis/marketData";
import { buyableCash, cancelOrder, isPensionAccount, listDayOrders } from "../kis/orders";
import { getBalance, krBuyLimit, placeOrder } from "../kis/trading";
import { KIS_EXCHANGE } from "../kis/market";
import { cancelUsOrder, getUsBalance, listUsOrders, ORDER_EXCHANGE, placeUsOrder, quoteExchange, usBuyableQty, usCash, usQuote, usTotalAsset, type OrderExchange } from "../kis/overseas";
import { isTossId } from "../settings/userdir";
import { lookupCodes } from "../stocks/master";
import { refreshCalendar, tradingDay } from "../market/holidays";
import { minusDays } from "../auto/time";
import { KR_BUY_BAND, US_LIMIT_BAND } from "../auto/session";
import { BUY_GAP, type Broker } from "../auto/morning";
import type { KisRaw } from "../manual/value";
import type { User } from "../settings/users";
import { quoteVia, type BrokerAdapter, type Env } from "./types";

/** 미국 종목의 거래소 (종목 목록에서 찾고, 없으면 현재가 조회로 찾아 기억) */
const exchangeCache = new Map<string, OrderExchange>();

function usTrader(u: User, e: Env, client: KisClient): Broker {
  const exchangeOf = async (ticker: string): Promise<OrderExchange> => {
    const hit = exchangeCache.get(ticker);
    if (hit) return hit;
    const m = lookupCodes([ticker], e).find((s) => KIS_EXCHANGE[s.market ?? ""])?.market;
    const x = m ? ORDER_EXCHANGE[KIS_EXCHANGE[m]] : ORDER_EXCHANGE[(await usQuote(client, ticker)).exchange];
    exchangeCache.set(ticker, x);
    return x;
  };
  const quote = quoteVia(e, u.id, { id: "kis", label: "한국투자증권", quote: async (t) => (await usQuote(client, t, [quoteExchange(await exchangeOf(t))])).price });
  /** 낸 주문의 종목·거래소·수량 (취소할 때 필요) */
  const placed = new Map<string, { ticker: string; exchange: OrderExchange; qty: number }>();
  return {
    env: client.env,
    balance: async () => {
      const b = await getUsBalance(client);
      // 총자산(원)은 따로 조회. 못 읽으면 0 → 성과 기록은 전략 계산만
      const total = await usTotalAsset(client).catch(() => 0);
      return { ...b, totalValue: total };
    },
    // 그 종목을 지금 가격에 몇 주 살 수 있는지를 원화 금액으로 (아침 주문의 "현금이 충분한가" 판단용)
    buyable: async (code, price) => {
      const x = await exchangeOf(code);
      const q = await quote(code);
      return (await usBuyableQty(client, code, x, q * (1 + US_LIMIT_BAND))) * price * (1 + BUY_GAP);
    },
    place: async (o) => {
      const x = await exchangeOf(o.code);
      const q = await quote(o.code);
      const res = await placeUsOrder(client, { ticker: o.code, exchange: x, side: o.side, qty: o.qty, price: q * (o.side === "buy" ? 1 + US_LIMIT_BAND : 1 - US_LIMIT_BAND) });
      placed.set(res.orderNo.replace(/^0+/, ""), { ticker: o.code, exchange: x, qty: o.qty });
      return res;
    },
    orders: (date) => listUsOrders(client, minusDays(date, 1), minusDays(date, -1)),
    cancel: async (o) => {
      let p = placed.get(o.orderNo.replace(/^0+/, ""));
      if (!p) {
        // 앱이 다시 켜져 기억이 없으면 주문 내역에서 찾음
        const today = new Date().toISOString().slice(0, 10);
        const row = (await listUsOrders(client, minusDays(today, 2), minusDays(today, -1))).find((r) => r.orderNo.replace(/^0+/, "") === o.orderNo.replace(/^0+/, ""));
        if (!row) throw new Error("취소할 주문을 찾지 못했습니다");
        p = { ticker: row.code, exchange: await exchangeOf(row.code), qty: row.openQty || row.qty };
      }
      return cancelUsOrder(client, { orderNo: o.orderNo, ...p });
    },
    openDay: async (date) => {
      await refreshCalendar(e).catch(() => undefined);
      return tradingDay("US", date, e).open;
    },
    quote,
  };
}

export const PENSION_NO_ORDER = "퇴직연금 계좌는 한국투자증권 API로 주문할 수 없어 주문을 보내지 않습니다.";

function krTrader(u: User, e: Env, client: KisClient): Broker {
  const quote = quoteVia(e, u.id, kisMarket(client));
  return {
    env: client.env,
    ...(isPensionAccount(client.cred.acntPrdtCd) ? { manualOnly: PENSION_NO_ORDER } : {}),
    balance: () => getBalance(client),
    buyable: (code, price) => buyableCash(client, code, price),
    place: async (o) => {
      if (o.side !== "buy" || o.type !== "market") return placeOrder(client, o);
      const q = await quote(o.code).catch(() => 0);
      return placeOrder(client, q > 0 ? { ...o, type: "limit", price: krBuyLimit(q, KR_BUY_BAND) } : o);
    },
    orders: (date) => listDayOrders(client, date),
    cancel: (o) => cancelOrder(client, o),
    quote,
    openDay: async (date) => {
      await refreshCalendar(e).catch(() => undefined);
      return tradingDay("KR", date, e).open;
    },
  };
}

async function read(u: User, e: Env, acct?: string): Promise<KisRaw | null> {
  const ke = kisEnvFor(u, e, acct);
  const c = credentialsFor(tradeEnv(ke), ke);
  if (!c?.cano || !c.acntPrdtCd) return null;
  const client = getClient(c);
  const kr = await getBalance(client);
  const out: KisRaw = { env: client.env, kr: { cash: kr.cash, total: kr.totalValue, holdings: kr.holdings } };
  if (isPensionAccount(c.acntPrdtCd)) return out;
  try {
    const us = await getUsBalance(client);
    // 달러 예수금 (해외 매수가능금액의 주문 가능 외화). 한 번 실패하면 한 번 더 물어봄
    let cash: { usd: number; fx: number } | undefined;
    try { cash = await usCash(client).catch(() => usCash(client)); }
    catch (err) { out.cashNote = `달러 예수금을 읽지 못해 평가액에서 뺐습니다: ${(err as Error).message}`; }
    if (us.holdings.length || cash) out.us = { holdings: us.holdings, ...(cash ? { cashUsd: cash.usd, ...(cash.fx > 0 ? { fx: cash.fx } : {}) } : {}) };
  } catch (err) {
    out.note = `미국 잔고를 읽지 못했습니다: ${(err as Error).message}`;
  }
  return out;
}

export const kisBroker: BrokerAdapter = {
  id: "kis",
  label: "한국투자증권",
  owns: (acct) => !isTossId(acct),
  connected: (u, e, acct) => {
    let ke: Env;
    try { ke = kisEnvFor(u, e, acct); } catch { return false; }
    const c = credentialsFor(tradeEnv(ke), ke);
    return !!(c?.cano && c.acntPrdtCd);
  },
  reader: read,
  trader: (u, e, market, acct) => {
    const client = getClient(tradeCredentialsFor(u, e, acct));
    return market === "US" ? usTrader(u, e, client) : krTrader(u, e, client);
  },
};
