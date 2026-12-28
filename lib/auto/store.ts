import fs from "fs";
import { normalizeTicker } from "../data/market";
import { STRATEGIES } from "../strategies";
import { cleanStrategy, loadStrategies, type SavedStrategy } from "../strategies/library";
import { acctFile, KIS_ID, OWNER_ID, userFile, writeUserFile } from "../settings/userdir";
import type { EveningReport } from "./evening";

type Env = Record<string, string | undefined>;

export interface AutoPlan {
  strategy?: SavedStrategy;
  builtin?: string;
  label: string;
  tickers: string[];
  startDate: string;
  enabled: boolean;
  intraday?: boolean;
  /** false 면 계좌 입출금을 전략 계산에 넣지 않음 */
  flows?: boolean;
  /** false 면 리밸런싱 사이에 생긴 현금을 금리 ETF에 넣지 않음 */
  park?: boolean;
  /** true 면 전략에 없는 보유 종목도 리밸런싱 날 팖 */
  sellOthers?: boolean;
  realConfirmedAt?: string;
  updatedAt: string;
}

export function keepRealConfirm(prev: AutoPlan | null, next: AutoPlan): AutoPlan {
  if (!prev?.realConfirmedAt) return next;
  const same = prev.label === next.label && prev.tickers.join(",") === next.tickers.join(",")
    && JSON.stringify(prev.strategy ?? prev.builtin) === JSON.stringify(next.strategy ?? next.builtin);
  return same ? { ...next, realConfirmedAt: prev.realConfirmedAt } : next;
}

export const REAL_NOT_CONFIRMED = "주문 계좌가 실전인데 실전 전환을 아직 확인하지 않아 주문하지 않습니다. 계좌 화면의 \"실전 전환\"에서 확인하세요.";

export const intradayOn = (p: Pick<AutoPlan, "intraday">) => p.intraday !== false;
export const flowsOn = (p: Pick<AutoPlan, "flows">) => p.flows !== false;
export const parkOn = (p: Pick<AutoPlan, "park">) => p.park !== false;

export const MAX_LOG = 60;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export type StrategyKind = "builtin" | "cycle" | "builder" | "custom";
export const planKind = (p: Pick<AutoPlan, "strategy" | "builtin">): StrategyKind =>
  !p.strategy ? "builtin" : p.strategy.cycle ? "cycle" : p.strategy.builder ? "builder" : "custom";

export function cleanPlan(x: any, user: string, today: string, lib: SavedStrategy[]): AutoPlan {
  const key = String(x?.strategy ?? "").trim();
  if (!key) throw new Error("운용할 전략을 고르세요.");
  let strategy: SavedStrategy | undefined, builtin: string | undefined, label: string;
  if (key.startsWith("builtin:")) {
    const id = key.slice(8);
    const def = STRATEGIES.find((s) => s.id === id);
    if (!def) throw new Error(`'${id}' 기본 전략이 없습니다.`);
    builtin = def.id; label = def.name;
  } else {
    const name = key.replace(/^saved:/, "");
    const s = lib.find((v) => v.name === name);
    if (!s) throw new Error(`'${name}' 전략이 보관함에 없습니다. 백테스트 화면에서 먼저 저장하세요.`);
    strategy = cleanStrategy(s); label = s.name;
  }
  const own = strategy ? strategyTickers(strategy) : null;
  const raw = own ?? (Array.isArray(x?.tickers) ? x.tickers.map(String) : String(x?.tickers ?? "").split(/[\s,]+/));
  const tickers = [...new Set(raw.map(normalizeTicker).filter(Boolean))].slice(0, 20) as string[];
  if (strategy?.cycle && !tickers.length) throw new Error("적립·분할 매도 전략은 대상 종목을 넣어야 합니다 (예: 069500).");
  let startDate = String(x?.startDate ?? "").trim();
  if (!ISO.test(startDate)) startDate = today;
  if (startDate > today) startDate = today;
  const intraday = typeof strategy?.intraday === "boolean" ? strategy.intraday : x?.intraday !== false;
  return { strategy, builtin, label, tickers, startDate, enabled: x?.enabled !== false, intraday, flows: x?.flows !== false, park: x?.park !== false, sellOthers: x?.sellOthers === true, updatedAt: new Date().toISOString() };
}

export function strategyTickers(s: SavedStrategy): string[] | null {
  const u = s.universe;
  if (!u) return null;
  if (u.mode === "top") return [];
  return [...new Set(u.tickers.split(/[\s,]+/).map(normalizeTicker).filter(Boolean))].slice(0, 20) as string[];
}

const stratKey = (s?: SavedStrategy) => (s ? JSON.stringify({ ...s, updatedAt: undefined }) : "");

export function syncPlan(plan: AutoPlan, lib: SavedStrategy[]): AutoPlan {
  if (!plan.strategy) return plan;
  const found = lib.find((v) => v.name === plan.strategy!.name);
  if (!found) return plan;
  let fresh: SavedStrategy;
  try { fresh = cleanStrategy(found); } catch { return plan; }
  const own = strategyTickers(fresh);
  const tickers = own ?? plan.tickers;
  const intraday = typeof fresh.intraday === "boolean" ? fresh.intraday : plan.intraday;
  const changed = stratKey(fresh) !== stratKey(plan.strategy) || tickers.join(",") !== plan.tickers.join(",");
  if (!changed && intraday === plan.intraday) return plan;
  return { ...plan, strategy: fresh, tickers, intraday };
}

export function loadPlan(user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID): AutoPlan | null {
  try {
    const j = JSON.parse(fs.readFileSync(userFile(acctFile("auto.json", acct), user, e), "utf8"));
    if (!(j && typeof j === "object" && j.plan && typeof j.plan === "object")) return null;
    return syncPlan(j.plan as AutoPlan, loadStrategies(e, user));
  } catch { return null; }
}

/** 화면에서 저장한 그대로의 종목 (내 전략의 최신 목록을 따라가기 전) */
function storedTickers(user: string, e: Env, acct: string): string[] {
  try {
    const t = JSON.parse(fs.readFileSync(userFile(acctFile("auto.json", acct), user, e), "utf8"))?.plan?.tickers;
    return Array.isArray(t) ? t.map(String) : [];
  } catch { return []; }
}

const ownedFile = (user: string, e: Env, acct: string) => userFile(acctFile("auto-owned.json", acct), user, e);

/** 이 계좌에서 전략이 담은 종목. 계산 기록을 지워도 남아, 전략 목록에서 빠진 뒤에도 팔 수 있음 */
export function loadOwned(user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID): string[] {
  let saved: string[] = [];
  try { const j = JSON.parse(fs.readFileSync(ownedFile(user, e, acct), "utf8")); if (Array.isArray(j)) saved = j.map(String); } catch { }
  const log = loadLog(user, e, acct).flatMap((x) => [
    ...x.orders.filter((o) => o.side === "buy").map((o) => o.ticker),
    ...(x.targets ?? []).filter((t) => t.targetQty > 0 && !t.outside).map((t) => t.ticker),
  ]);
  return [...new Set([...saved, ...log, ...storedTickers(user, e, acct), ...(loadPlan(user, e, acct)?.tickers ?? [])])];
}

/** 지금 들고 있는 것만 남겨 저장 */
export function saveOwned(held: string[], user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID): void {
  const owned = loadOwned(user, e, acct).filter((t) => held.includes(t));
  writeUserFile(acctFile("auto-owned.json", acct), JSON.stringify(owned), user, e);
}

export function savePlan(plan: AutoPlan | null, user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID): void {
  writeUserFile(acctFile("auto.json", acct), JSON.stringify({ plan }, null, 1), user, e);
  if (!plan) writeUserFile(acctFile("auto-owned.json", acct), "[]", user, e);
}

export function loadLog(user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID): EveningReport[] {
  try {
    const j = JSON.parse(fs.readFileSync(userFile(acctFile("auto-log.json", acct), user, e), "utf8"));
    return Array.isArray(j) ? j : [];
  } catch { return []; }
}

export function appendLog(r: EveningReport, user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID): EveningReport[] {
  const list = [r, ...loadLog(user, e, acct).filter((x) => !(x.runDate === r.runDate && x.trigger === r.trigger))].slice(0, MAX_LOG);
  writeUserFile(acctFile("auto-log.json", acct), JSON.stringify(list), user, e);
  return list;
}
