/**
 * 내 계좌 목록 하나: 자동 주문 계좌(한국투자증권·토스증권)와 수동 계좌를 같은 모양으로.
 * 저장은 그대로 (auto.json 운용, manual.json 계좌). 화면은 이 목록 하나로 계좌를 고른다.
 */
import { loadLog, loadPlan, type AutoPlan } from "../auto/store";
import { planMarkets } from "../auto/session";
import { tradeEnv } from "../kis/config";
import { kisAccountIds, kisAccountName, kisEnvFor } from "../kis/userkeys";
import { brokerOf } from "../brokers";
import { hasKisAccount } from "../manual/kis";
import { accountReturns } from "../manual/returns";
import { accountValue, loadAccounts, loadManualLog } from "../manual/store";
import { KIS_ID, kisViewIn, loadHistory } from "../manual/value";
import type { User } from "../settings/users";
import { mergedHistory } from "./ledgerStore";
import { loadOrder } from "./order";
import { sortByOrder } from "./sortOrder";

type Env = Record<string, string | undefined>;

export interface AccountSummary {
  id: string;
  name: string;
  broker: string;
  /** auto: 앱이 증권사에 주문 / manual: 안내를 보고 직접 주문 */
  mode: "auto" | "manual";
  env?: "real" | "mock";
  plan: { label: string; enabled: boolean; markets: ("KR" | "US")[] } | null;
  /** 마지막으로 기록한 평가액 (자동 매매 계좌는 마지막 잔고 조회) */
  total: number | null;
  /** 누적 수익률 % (기록이 이틀 이상일 때) */
  ret: number | null;
  since: string | null;
  /** 마지막 계산의 할 일 수와 계산일 */
  todo: number;
  runDate: string | null;
  href: string;
}

const planOf = (p: AutoPlan | null, markets: ("KR" | "US")[]) => (p ? { label: p.label, enabled: p.enabled, markets } : null);

export function listAccounts(u: User, e: Env = process.env): AccountSummary[] {
  const h = loadHistory(u.id, e);
  const m = mergedHistory(u.id, h, e);
  const retOf = (id: string) => {
    const r = accountReturns(m.points[id] ?? [], m.flows[id] ?? []);
    return r.length > 1 ? { ret: r.at(-1)!.ret, since: r[0].date } : { ret: null, since: null };
  };
  const out: AccountSummary[] = [];
  for (const id of kisAccountIds(u.id, e)) {
    if (!hasKisAccount(u, e, id)) continue;
    const plan = loadPlan(u.id, e, id);
    const last = plan ? loadLog(u.id, e, id).find((r) => r.status === "ok") : undefined;
    const env = tradeEnv(kisEnvFor(u, e, id));
    out.push({
      id, name: `${kisAccountName(u.id, id, e)}${env === "mock" ? " (모의)" : ""}`, broker: brokerOf(id).label, mode: "auto", env,
      plan: planOf(plan, plan ? planMarkets(plan) : []), total: kisViewIn(h, id)?.total ?? null, ...retOf(id),
      todo: last?.orders.length ?? 0, runDate: last?.runDate ?? null, href: `/accounts?id=${id}`,
    });
  }
  const logs = loadManualLog(u.id, e);
  for (const a of loadAccounts(u.id, e)) {
    const last = (logs[a.id] ?? []).find((r) => r.status === "ok");
    out.push({
      id: a.id, name: a.name, broker: a.broker, mode: "manual",
      plan: planOf(a.plan, a.plan ? planMarkets(a.plan) : []),
      total: Math.round(accountValue(a, (t) => h.prices?.map[t]?.close)), ...retOf(a.id),
      todo: last?.orders.length ?? 0, runDate: last?.runDate ?? null, href: `/accounts?id=${a.id}`,
    });
  }
  return sortByOrder(out, loadOrder(u.id, e));
}
