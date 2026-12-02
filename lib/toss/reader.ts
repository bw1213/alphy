/** 대시보드·저녁 계산용 토스증권 잔고 (조회만) */
import type { TossClient } from "./client";
import type { KisRaw } from "../manual/value";
import { parseHoldings, tossCash, tossFx, tossHoldings } from "./trading";

export async function tossRaw(c: TossClient, account: string): Promise<KisRaw> {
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
  return out;
}
