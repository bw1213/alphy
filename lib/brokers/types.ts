/**
 * 증권사 계좌 연결 공통 모양. 증권사 하나 = BrokerAdapter 하나 (index.ts 의 BROKERS 에 추가).
 * 시장 정보(현재가·일봉·휴장일·종목 목록)는 계좌와 따로 lib/market/provider.ts 의 MarketData 로 붙인다.
 */
import type { User } from "../settings/users";
import type { Broker } from "../auto/morning";
import type { KisRaw } from "../manual/value";
import type { Market } from "../market/provider";
import type { MarketData } from "../market/provider";
import { firstOk } from "../market/provider";
import { marketSources } from "../market/sources";

export type Env = Record<string, string | undefined>;

export interface BrokerAdapter {
  /** 계좌 id 앞부분 (kis, toss …) */
  readonly id: string;
  /** 화면 이름 */
  readonly label: string;
  /** 이 증권사 계좌 id 인지 */
  owns(acct?: string): boolean;
  /** 키·계좌번호가 다 있어 연결할 수 있는지 */
  connected(u: User, e: Env, acct?: string): boolean;
  /** 자동 매매 주문 연결 (실전 잠금 등 못 쓰면 에러) */
  trader(u: User, e: Env, market: Market, acct?: string): Broker;
  /** 잔고 읽기 (조회만). 키가 없으면 null */
  reader(u: User, e: Env, acct?: string): Promise<KisRaw | null>;
}

/** 현재가: 시장 정보 출처(토스증권 → 한국투자증권) 순서대로, 마지막에 그 계좌의 연결 */
export function quoteVia(e: Env, userId: string, own?: MarketData) {
  return async (code: string) => (await firstOk([...marketSources(e, userId), ...(own ? [own] : [])], "quote", (fn) => fn(code))).value;
}
