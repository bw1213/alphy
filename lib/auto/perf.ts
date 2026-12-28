/**
 * 매일 성과 기록 (서버 전용): 저녁 계산 때 실제 계좌 평가액을 남긴다.
 *
 * "운용을 시작한 날의 계좌 총평가액"을 기준(base)으로 잡고
 * 그 뒤 늘거나 준 금액에서 입금·출금(전체 계좌 화면의 입출금 기록)을 뺀 것을 자동 매매의 손익으로 본다.
 * 운용 전략(이름·시작일)이나 주문 계좌(모의↔실전)가 바뀌면 기록을 새로 시작한다.
 *
 * 저장: users/<사용자>/auto-perf.json
 */
import fs from "fs";
import { acctFile, KIS_ID, OWNER_ID, userFile, writeUserFile } from "../settings/userdir";
import type { AutoPlan } from "./store";

type Env = Record<string, string | undefined>;

export interface PerfPoint {
  date: string;
  /** 계좌 총평가액 (못 읽은 날은 없음) */
  total?: number;
  cash?: number;
  stock?: number;
  /** 자동 매매 손익 = 총평가액 − 기준 */
  pnl?: number;
}

export interface PerfFile {
  /** 어떤 운용의 기록인지 (바뀌면 새로 시작) */
  key: string;
  env?: "real" | "mock";
  /** 기준: 운용을 시작한 날 저녁의 계좌 총평가액 */
  base?: { date: string; total: number };
  points: PerfPoint[];
}

export const MAX_POINTS = 20_000;
export const perfKey = (p: Pick<AutoPlan, "label" | "startDate">, env?: "real" | "mock") => `${p.label}|${p.startDate}|${env ?? "?"}`;
/** 운용 금액이 들어 있던 예전 키(이름|시작일|금액|계좌)도 같은 운용으로 */
const sameKey = (k: string, key: string) => k === key || k.replace(/\|(\d{4}-\d{2}-\d{2})\|\d+\|([^|]*)$/, "|$1|$2") === key;

export function loadPerf(user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID): PerfFile | null {
  try { const j = JSON.parse(fs.readFileSync(userFile(acctFile("auto-perf.json", acct), user, e), "utf8")); return j && Array.isArray(j.points) ? j : null; } catch { return null; }
}
export function savePerf(f: PerfFile | null, user: string = OWNER_ID, e: Env = process.env, acct: string = KIS_ID) {
  writeUserFile(acctFile("auto-perf.json", acct), JSON.stringify(f ?? {}), user, e);
}

/** 이 운용의 기록 (운용이 바뀌었으면 빈 기록) */
export function perfFor(prev: PerfFile | null, plan: AutoPlan, env?: "real" | "mock"): PerfFile {
  const key = perfKey(plan, env);
  if (prev && sameKey(prev.key, key)) return prev.key === key ? prev : { ...prev, key };
  return { key, env, points: [] };
}

/** 기준일 뒤 입금(+)·출금(−) 합: 손익에서 뺀다 */
export function flowsAfter(base: PerfFile["base"], flows: { date: string; amount: number }[]): number {
  return base ? flows.filter((f) => f.date > base.date).reduce((a, f) => a + f.amount, 0) : 0;
}

/** 그날 기록을 더함 (같은 날이면 바꿈). 기준이 없으면 오늘 계좌 평가액을 기준으로. flow = 기준 뒤 입출금 합 */
export function addPoint(f: PerfFile, p: { date: string; total?: number; cash?: number; stock?: number; flow?: number }): PerfFile {
  if (p.total == null) return f;
  const base = f.base ?? { date: p.date, total: p.total };
  const pt: PerfPoint = { date: p.date, total: Math.round(p.total), cash: Math.round(p.cash ?? 0), stock: Math.round(p.stock ?? 0), pnl: Math.round(p.total - base.total - (f.base ? p.flow ?? 0 : 0)) };
  const points = [...f.points.filter((x) => x.date !== p.date), pt].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_POINTS);
  return { ...f, base, points };
}

/**
 * 기준 다시 잡기: 입금·출금 뒤에 누름. 마지막 기록의 손익은 그대로 두고, 지금 계좌 평가액에 맞춰 기준을 옮긴다.
 * (지금 평가액 − 새 기준 = 마지막으로 기록한 손익)
 */
export function rebase(f: PerfFile, totalNow: number, date: string): PerfFile {
  const last = [...f.points].reverse().find((x) => x.pnl != null);
  return { ...f, base: { date, total: Math.round(totalNow - (last?.pnl ?? 0)) } };
}

/**
 * 손익 처음부터: 계좌 평가액을 잘못 읽은 기록이 섞였을 때. 지금 평가액을 새 기준(손익 0)으로 잡고
 * 예전 기록의 계좌 손익은 지움 (전략 계산값과 평가액 자체는 남김).
 */
export function resetBase(f: PerfFile, totalNow: number, date: string): PerfFile {
  return { ...f, base: { date, total: Math.round(totalNow) }, points: f.points.map(({ pnl: _p, ...x }) => x) };
}

export interface PerfSummary {
  days: number;
  pnl?: number; pnlPct?: number;
}
export function summarize(f: PerfFile | null): PerfSummary | null {
  if (!f?.points.length) return null;
  const acct = [...f.points].reverse().find((x) => x.pnl != null);
  // 기준 + 그 뒤 입출금
  const b = acct?.total != null ? acct.total - acct.pnl! : f.base?.total ?? 0;
  return { days: f.points.length, ...(acct ? { pnl: acct.pnl!, ...(b > 0 ? { pnlPct: (acct.pnl! / b) * 100 } : {}) } : {}) };
}
