/** 토스증권 계좌: 국내는 시장가, 미국은 현재가 ±1% 지정가 (가격은 달러) */
import { checkTradeReady } from "../kis/access";
import { tossAccountFor } from "../kis/userkeys";
import { isTossId } from "../settings/userdir";
import { getTossClient } from "../toss/client";
import { tossMarket } from "../toss/market";
import { tossRaw } from "../toss/reader";
import { tossBalance, tossCancel, tossCash, tossDayOrders, tossFx, tossPlace } from "../toss/trading";
import { krBuyLimit } from "../kis/trading";
import { refreshCalendar, tradingDay } from "../market/holidays";
import { KR_BUY_BAND, US_LIMIT_BAND } from "../auto/session";
import { BUY_GAP } from "../auto/morning";
import { quoteVia, type BrokerAdapter } from "./types";

export const tossBroker: BrokerAdapter = {
  id: "toss",
  label: "토스증권",
  owns: (acct) => isTossId(acct),
  connected: (u, e, acct) => !!tossAccountFor(u.id, acct, e),
  reader: async (u, e, acct) => {
    const t = tossAccountFor(u.id, acct, e);
    return t ? tossRaw(getTossClient(t), t.account) : null;
  },
  trader: (u, e, market, acct) => {
    checkTradeReady(u, e, acct);
    const t = tossAccountFor(u.id, acct, e)!;
    const c = getTossClient(t);
    const us = market === "US";
    const quote = quoteVia(e, u.id, tossMarket(c));
    return {
      env: "real",
      balance: async () => {
        const b = await tossBalance(c, t.account, market);
        if (!us) return b;
        const [usd, fx] = await Promise.all([tossCash(c, t.account, "USD"), tossFx(c)]).catch(() => [0, 0]);
        return { ...b, totalValue: fx > 0 ? Math.round((b.stockValue + usd) * fx) : 0 };
      },
      buyable: async (code, price) => {
        if (!us) return tossCash(c, t.account, "KRW");
        const limit = (await quote(code)) * (1 + US_LIMIT_BAND);
        const qty = Math.floor((await tossCash(c, t.account, "USD")) / limit);
        return qty * price * (1 + BUY_GAP);
      },
      place: async (o) => {
        if (!us) {
          if (o.side !== "buy" || o.type !== "market") return tossPlace(c, t.account, o, market);
          const q = await quote(o.code).catch(() => 0);
          return tossPlace(c, t.account, q > 0 ? { ...o, type: "limit", price: krBuyLimit(q, KR_BUY_BAND) } : o, market);
        }
        const q = await quote(o.code);
        return tossPlace(c, t.account, { ...o, type: "limit", price: q * (o.side === "buy" ? 1 + US_LIMIT_BAND : 1 - US_LIMIT_BAND) }, market);
      },
      orders: (date) => tossDayOrders(c, t.account, date, market),
      cancel: (o) => tossCancel(c, t.account, o.orderNo),
      quote,
      openDay: async (date) => {
        await refreshCalendar(e).catch(() => undefined);
        return tradingDay(market, date, e).open;
      },
    };
  },
};
