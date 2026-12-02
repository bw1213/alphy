/**
 * 시장 정보를 어느 증권사 API 에서 받을지 순서: 토스증권 → 한국투자증권.
 * 키는 그 사람 것 → 관리자(owner) 것 → (사람을 안 정했을 때) 다른 사람 것.
 */
import type { MarketData } from "./provider";
import { quoteCredentials, type KisCredentials } from "../kis/config";
import { getClient } from "../kis/client";
import { kisMarket } from "../kis/marketData";
import { extraKisAccounts, kisAccountIds, kisEnvFor } from "../kis/userkeys";
import { isTossId, OWNER_ID } from "../settings/userdir";
import { listUsers } from "../settings/users";
import { getTossClient, type TossCredentials } from "../toss/client";
import { tossMarket } from "../toss/market";

type Env = Record<string, string | undefined>;

const PER_BROKER = 2;

function tossKeys(uid: string, e: Env): TossCredentials[] {
  try {
    return extraKisAccounts(uid, e)
      .filter((a) => a.broker === "toss" && isTossId(a.id) && a.appKey?.trim() && a.appSecret?.trim())
      .map((a) => ({ clientId: a.appKey!.trim(), clientSecret: a.appSecret!.trim() }));
  } catch { return []; }
}

function kisKeys(uid: string, e: Env): KisCredentials[] {
  const out: KisCredentials[] = [];
  try {
    for (const id of kisAccountIds(uid, e)) {
      if (isTossId(id)) continue;
      const c = quoteCredentials(kisEnvFor({ id: uid }, e, id));
      if (c) out.push(c);
    }
  } catch { /* 키를 못 풂 */ }
  return out.sort((a, b) => (a.env === b.env ? 0 : a.env === "real" ? -1 : 1));
}

/** userId 를 주면 그 사람 → owner 순, 안 주면 owner → 다른 사람 순 */
export function marketSources(e: Env = process.env, userId?: string): MarketData[] {
  const order = [...new Set([userId ?? OWNER_ID, OWNER_ID, ...(userId ? [] : safeUsers(e))])];
  const toss = new Map<string, MarketData>(), kis = new Map<string, MarketData>();
  for (const uid of order) {
    for (const t of tossKeys(uid, e)) if (toss.size < PER_BROKER && !toss.has(t.clientId)) toss.set(t.clientId, tossMarket(getTossClient(t)));
    for (const k of kisKeys(uid, e)) if (kis.size < PER_BROKER && !kis.has(`${k.env}:${k.appKey}`)) kis.set(`${k.env}:${k.appKey}`, kisMarket(getClient(k)));
  }
  return [...toss.values(), ...kis.values()];
}

function safeUsers(e: Env): string[] {
  try { return listUsers(e).filter((u) => !u.disabled).map((u) => u.id); } catch { return []; }
}
