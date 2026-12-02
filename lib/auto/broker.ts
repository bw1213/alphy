/** 그 사람의 증권사 계좌로 아침 주문을 내는 연결 (서버 전용). 증권사별 구현은 lib/brokers */
import { brokerOf } from "../brokers";
import type { User } from "../settings/users";
import type { Broker } from "./morning";
import type { Market } from "./session";

type Env = Record<string, string | undefined>;

export function brokerFor(u: User, e: Env = process.env, market: Market = "KR", acct?: string): Broker {
  return brokerOf(acct).trader(u, e, market, acct);
}
