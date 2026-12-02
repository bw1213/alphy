/**
 * 대시보드용 증권사 계좌 잔고 읽기 (서버 전용, 조회만). 키·계좌번호가 없으면 null (오류 아님).
 * 잔고 조회는 주문이 아니라서 실전 주문 잠금과 상관없이 읽는다.
 */
import { brokerOf } from "../brokers";
import type { User } from "../settings/users";
import type { KisRaw } from "./value";

type Env = Record<string, string | undefined>;

export function hasKisAccount(u: User, e: Env = process.env, acct?: string): boolean {
  return brokerOf(acct).connected(u, e, acct);
}

export const kisReader = (u: User, e: Env = process.env, acct?: string) => (): Promise<KisRaw | null> => brokerOf(acct).reader(u, e, acct);
