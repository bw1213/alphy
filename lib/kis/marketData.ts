/** 한국투자증권 시장 정보 (토스증권이 안 될 때 대신 씀) */
import type { MarketData, MarketDay } from "../market/provider";
import { isUsTicker } from "../data/market";
import { lookupCodes } from "../stocks/master";
import type { KisClient } from "./client";
import { KIS_EXCHANGE, kisDaily, kisIndexDaily, kisQuote, kisSp500Daily, kisUsdKrwDaily, kisUsSplitOnlyDaily, type KisExchange } from "./market";
import { usQuote } from "./overseas";

const ymd = (d: string) => d.replace(/-/g, "");
const fromYmd = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

/** KIS 국내휴장일조회 (실전 앱키만 됨). 기준일부터 증권사가 주는 만큼 */
export async function fetchKrDays(client: KisClient, from: string, pages = 3): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  let nk = "", fk = "", cont = "";
  for (let p = 0; p < pages; p++) {
    const { body, trCont } = await client.call({
      method: "GET",
      path: "/uapi/domestic-stock/v1/quotations/chk-holiday",
      trId: "CTCA0903R",
      query: { BASS_DT: ymd(from), CTX_AREA_NK: nk, CTX_AREA_FK: fk },
      trCont: cont,
    });
    for (const r of ((body.output as any[]) ?? [])) {
      const d = String(r?.bass_dt ?? "");
      if (/^\d{8}$/.test(d)) out[fromYmd(d)] = String(r.opnd_yn).toUpperCase() === "Y";
    }
    if (trCont !== "M" && trCont !== "F") break;
    nk = String(body.ctx_area_nk ?? "").trim(); fk = String(body.ctx_area_fk ?? "").trim(); cont = "N";
    if (!nk && !fk) break;
  }
  return out;
}

const exchangesOf = (ticker: string): KisExchange[] | undefined => {
  try {
    const m = lookupCodes([ticker]).find((s) => KIS_EXCHANGE[s.market ?? ""])?.market;
    return m ? [KIS_EXCHANGE[m]] : undefined;
  } catch { return undefined; }
};

export function kisMarket(client: KisClient): MarketData {
  return {
    id: "kis",
    label: "한국투자증권",
    quote: async (code) => isUsTicker(code) ? (await usQuote(client, code)).price : (await kisQuote(client, code)).price,
    dayVolume: async (code) => (await kisQuote(client, code)).volume,
    daily: (code, start, end) => code === "KOSPI" ? kisIndexDaily(client, start, end) : kisDaily(client, code, start, end),
    usDaily: (ticker, start, end) => kisUsSplitOnlyDaily(client, ticker, start, end, exchangesOf(ticker)),
    fxDaily: (start, end) => kisUsdKrwDaily(client, start, end),
    sp500Daily: (start, end) => kisSp500Daily(client, start, end),
    calendar: async (market, from): Promise<MarketDay[]> => {
      if (market !== "KR") throw new Error("미국 장 운영 조회는 하지 않습니다");
      return Object.entries(await fetchKrDays(client, from)).map(([date, open]) => ({ date, open }));
    },
  };
}
