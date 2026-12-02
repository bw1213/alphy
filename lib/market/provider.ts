/**
 * 시장 정보 출처(증권사 API) 공통 모양. 증권사마다 하나씩 만들고 marketSources() 가 순서를 정한다.
 * 없는 기능은 빼 두면 그 일은 다음 출처가 맡는다.
 */
import type { Bar } from "../engine/types";
import type { StockEntry } from "../stocks/master";

export type Market = "KR" | "US";

/** 그날 장 운영. 시각은 그 시장 시간 HH:MM, 평소와 다를 때만. timed: 장 시간까지 알려 준 출처 */
export interface MarketDay { date: string; open: boolean; openAt?: string; closeAt?: string; timed?: boolean }

export interface MarketData {
  /** "toss" | "kis" … (캐시·로그용) */
  readonly id: string;
  /** 화면에 보이는 이름 */
  readonly label: string;
  /** 현재가 (국내 원, 미국 달러) */
  quote?(code: string): Promise<number>;
  /** 그날(한국 날짜) 국내 누적 거래량. 그날 거래가 없으면 0 */
  dayVolume?(code: string, date: string): Promise<number>;
  /** 국내 일봉(수정주가). code 가 "KOSPI" 면 지수 */
  daily?(code: string, start: string, end: string): Promise<Bar[]>;
  /** 미국 일봉(달러, 액면분할만 반영) */
  usDaily?(ticker: string, start: string, end: string): Promise<Bar[]>;
  /** 원/달러 환율 일별 */
  fxDaily?(start: string, end: string): Promise<Bar[]>;
  /** S&P 500 일별 */
  sp500Daily?(start: string, end: string): Promise<Bar[]>;
  /** from 부터 앞으로 며칠의 장 운영 (그 시장 날짜) */
  calendar?(market: Market, from: string): Promise<MarketDay[]>;
  /** 시장 하나의 종목 목록 (KOSPI·KOSDAQ·NASDAQ·NYSE·AMEX) */
  stocks?(market: string): Promise<StockEntry[]>;
}

type Method = { [K in keyof MarketData]-?: MarketData[K] extends ((...a: any[]) => any) | undefined ? K : never }[keyof MarketData];

export class NoSourceError extends Error {}

/** 앞 출처부터 차례로 해 보고 처음 성공한 값. 다 실패하면 각 출처의 실패 이유를 모아 에러 */
export async function firstOk<K extends Method, T>(sources: MarketData[], method: K, run: (fn: NonNullable<MarketData[K]>, s: MarketData) => Promise<T>): Promise<{ value: T; by: MarketData }> {
  const errors: string[] = [];
  for (const s of sources) {
    const fn = s[method];
    if (typeof fn !== "function") continue;
    try { return { value: await run((fn as Function).bind(s) as NonNullable<MarketData[K]>, s), by: s }; }
    catch (e) { errors.push(`${s.label}: ${(e as Error).message}`); }
  }
  if (!errors.length) throw new NoSourceError("시장 정보를 받을 증권사 API 키가 없습니다. 설정 화면(/settings)에서 토스증권 또는 한국투자증권 키를 넣으세요.");
  throw new Error(errors.join(" / "));
}

export const supports = (sources: MarketData[], method: Method) => sources.some((s) => typeof s[method] === "function");

const plusDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);

/**
 * 일봉은 첫 출처 것을 쓰되, 시작이 요청보다 2주 넘게 늦으면(이력이 짧으면) 다음 출처와 비교해 더 긴 쪽.
 * by 는 실제로 쓴 출처
 */
export async function longestDaily(sources: MarketData[], method: "daily" | "usDaily", code: string, start: string, end: string): Promise<{ value: Bar[]; by: MarketData }> {
  const list = sources.filter((s) => typeof s[method] === "function");
  const first = await firstOk(list, method, (fn) => nonEmpty(fn(code, start, end), code));
  if (first.value[0].date <= plusDays(start, 14)) return first;
  let best = first;
  for (const s of list.slice(list.indexOf(first.by) + 1)) {
    try {
      const bars = await nonEmpty(s[method]!(code, start, end), code);
      if (bars[0].date < plusDays(best.value[0].date, -14)) best = { value: bars, by: s };
    } catch { /* 다음 출처 실패는 무시 */ }
  }
  return best;
}

async function nonEmpty(p: Promise<Bar[]>, code: string): Promise<Bar[]> {
  const bars = await p;
  if (!bars.length) throw new Error(`${code}: 데이터 없음`);
  return bars;
}
