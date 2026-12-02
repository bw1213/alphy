/** 대시보드·저녁 계산용 토스증권 잔고 (조회만) */
import type { TossClient } from "./client";
import type { KisRaw } from "../manual/value";
import { parseHoldings, tossCash, tossFx, tossHoldings } from "./trading";
import { tossEvent, type BrokerEvent, type TossTransaction } from "../accounts/brokerFlows";

const TX_TYPES = "DEPOSIT,WITHDRAWAL,SECURITIES_TRANSFER_IN,SECURITIES_TRANSFER_OUT,DIVIDEND,INTEREST,FEE";

/** 최근 days 일 매매 외 거래내역 (결제일 기준) */
export async function tossEvents(c: TossClient, account: string, fx: number, now = Date.now(), days = 31): Promise<BrokerEvent[]> {
  const from = new Date(now + 9 * 3600_000 - days * 86400_000).toISOString().slice(0, 10);
  const rows: TossTransaction[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await c.call<{ transactions: TossTransaction[]; nextCursor: string | null; hasNext: boolean }>({ method: "GET", path: "/api/v1/transactions", query: { transactionTypes: TX_TYPES, from, limit: "100", cursor }, account });
    rows.push(...(r?.transactions ?? []));
    if (!r?.hasNext || !r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return rows.map((t) => tossEvent(t, fx)).filter((x): x is BrokerEvent => !!x);
}

export async function tossRaw(c: TossClient, account: string, now = Date.now()): Promise<KisRaw> {
  const items = await tossHoldings(c, account);
  const kr = parseHoldings(items, "KR"), us = parseHoldings(items, "US");
  const krw = await tossCash(c, account, "KRW");
  const out: KisRaw = { env: "real", kr: { cash: krw, total: krw + kr.reduce((a, h) => a + h.value, 0), holdings: kr } };
  try {
    const usd = await tossCash(c, account, "USD");
    const fx = await tossFx(c).catch(() => 0);
    if (us.length || usd > 0) out.us = { holdings: us, cashUsd: usd, ...(fx > 0 ? { fx } : {}) };
  } catch (err) {
    out.cashNote = `달러 예수금을 읽지 못해 평가액에서 뺐습니다: ${(err as Error).message}`;
    if (us.length) out.us = { holdings: us };
  }
  try { out.events = await tossEvents(c, account, out.us?.fx ?? 0, now); }
  catch (err) { out.eventsNote = `토스 거래내역(입출금·배당)을 읽지 못했습니다: ${(err as Error).message}`; }
  return out;
}
