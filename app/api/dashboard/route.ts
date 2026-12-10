import { NextResponse } from "next/server";
import { brokerOf } from "@/lib/brokers";
import { requireUser } from "@/lib/settings/auth";
import { kst } from "@/lib/auto/time";
import { loadLog, loadPlan } from "@/lib/auto/store";
import { planMarket } from "@/lib/auto/session";
import { namedJobs, pollJob, startJob } from "@/lib/server/jobReply";
import { loadAccounts, loadManualLog, loadTrades } from "@/lib/manual/store";
import { KIS_ID, deleteFlow, kisViewIn, putFlow, loadHistory, refreshHistory, resolvePending, setReturnStart } from "@/lib/manual/value";
import { hasKisAccount } from "@/lib/manual/kis";
import { kisReaders } from "@/lib/auto/scheduler";
import { extraKisAccounts } from "@/lib/kis/userkeys";
import { allFills } from "@/lib/accounts/fills";
import { mergedHistory } from "@/lib/accounts/ledgerStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** 새로 고침은 증권사 잔고·시세를 받느라 오래 걸릴 수 있어 작업으로 (프록시 60초 제한) */
const refreshJobs = namedJobs<{ warnings: string[] }>("dashboard-refresh");

/** 전체 계좌 대시보드: 자동 매매 계좌(한국투자증권·토스증권) + 수동 계좌. ?job=<id> 는 새로 고침 결과 물어보기 */
export async function GET(req: Request) {
  const { user, denied } = requireUser(req);
  if (denied) return NextResponse.json({ error: denied[1] }, { status: denied[0] });
  const job = new URL(req.url).searchParams.get("job");
  if (job) return pollJob(refreshJobs, user.id, job);
  const h = loadHistory(user.id);
  const logs = loadManualLog(user.id);
  const plan = loadPlan(user.id);
  const autoLast = plan ? loadLog(user.id).find((r) => r.status === "ok") ?? null : null;
  const fresh = (id: string, p: { label: string; startDate: string } | null | undefined) => {
    const c = h.curves?.[id];
    return c && p && c.label === p.label && c.start === p.startDate ? [[id, c] as const] : [];
  };
  const curves = Object.fromEntries([
    ...fresh(KIS_ID, plan),
    ...extraKisAccounts(user.id).flatMap((a) => fresh(a.id, loadPlan(user.id, process.env, a.id))),
    ...loadAccounts(user.id).flatMap((a) => fresh(a.id, a.plan)),
  ]);
  const pick = (r: { runDate: string; orders: unknown[]; equity?: number; label: string } | null | undefined) => r ? { runDate: r.runDate, orders: r.orders, equity: r.equity ?? null, label: r.label } : null;
  return NextResponse.json({
    today: kst().date,
    prices: h.prices,
    ...(() => { const m = mergedHistory(user.id, h); return { points: m.points, retFlows: m.flows }; })(),
    flows: h.flows ?? {},
    starts: h.starts ?? {},
    curves,
    events: h.events ?? {},
    pending: h.pending ?? {},
    kis: hasKisAccount(user) ? { view: h.kis ?? null, plan: plan ? { label: plan.label, budget: plan.budget, enabled: plan.enabled, market: planMarket(plan) } : null, last: pick(autoLast) } : null,
    kisId: KIS_ID,
    kisMore: extraKisAccounts(user.id).filter((a) => hasKisAccount(user, process.env, a.id)).map((a) => {
      const p = loadPlan(user.id, process.env, a.id);
      return {
        id: a.id, name: a.name, broker: brokerOf(a.id).label, view: kisViewIn(h, a.id),
        plan: p ? { label: p.label, budget: p.budget, enabled: p.enabled, market: planMarket(p) } : null,
        last: pick(p ? loadLog(user.id, process.env, a.id).find((r) => r.status === "ok") : null),
      };
    }),
    manual: loadAccounts(user.id).map((a) => ({
      id: a.id, name: a.name, broker: a.broker, cash: a.cash, positions: a.positions,
      plan: a.plan ? { label: a.plan.label, budget: a.plan.budget, enabled: a.plan.enabled } : null,
      last: pick((logs[a.id] ?? []).find((r) => r.status === "ok")),
    })),
    trades: loadTrades(user.id).slice(0, 30),
    fills: allFills(user.id),
  }, { headers: { "Cache-Control": "no-store" } });
}

function accountOk(user: Parameters<typeof hasKisAccount>[0], id: string): boolean {
  if (id === KIS_ID || extraKisAccounts(user.id).some((a) => a.id === id)) return hasKisAccount(user, process.env, id);
  return loadAccounts(user.id).some((a) => a.id === id);
}

/**
 * { action: "refresh" } 시세·자동 매매 계좌 잔고를 새로 받아 오늘 점 기록
 * { action: "flow", accountId, date, amount, note?, id? } 입금(+)·출금(−) 기록 (id 는 고치기). 수동 계좌는 예수금에도 반영
 * { action: "deleteFlow", id }
 * { action: "retStart", accountId, date | null }   누적 수익률을 그날부터 계산 (null 은 처음부터)
 * { action: "pending", accountId, id, as: "flow" | "income" | "ignore" }   한국투자증권 평가액 차이 확인
 */
export async function POST(req: Request) {
  const { user, denied } = requireUser(req);
  if (denied) return NextResponse.json({ error: denied[1] }, { status: denied[0] });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "요청 형식 오류" }, { status: 400 }); }
  if (body?.action === "flow" || body?.action === "deleteFlow") {
    try {
      if (body.action === "deleteFlow") return NextResponse.json({ ok: true, account: deleteFlow(user.id, String(body.id ?? "")) });
      const id = String(body.accountId ?? "");
      if (!accountOk(user, id)) return NextResponse.json({ error: "그 계좌를 찾지 못했습니다." }, { status: 404 });
      return NextResponse.json({ ok: true, ...putFlow(user.id, id, { date: String(body.date ?? ""), amount: Number(body.amount), note: body.note }, body.id ? String(body.id) : undefined) });
    } catch (err) { return NextResponse.json({ error: (err as Error).message }, { status: 400 }); }
  }
  if (body?.action === "retStart") {
    const id = String(body.accountId ?? "");
    if (!accountOk(user, id)) return NextResponse.json({ error: "그 계좌를 찾지 못했습니다." }, { status: 404 });
    try { return NextResponse.json({ ok: true, starts: setReturnStart(user.id, id, body.date ? String(body.date) : null) }); }
    catch (err) { return NextResponse.json({ error: (err as Error).message }, { status: 400 }); }
  }
  if (body?.action === "pending") {
    const id = String(body.accountId ?? "");
    const as = String(body.as ?? "");
    if (!accountOk(user, id)) return NextResponse.json({ error: "그 계좌를 찾지 못했습니다." }, { status: 404 });
    if (as !== "flow" && as !== "income" && as !== "ignore") return NextResponse.json({ error: "알 수 없는 요청" }, { status: 400 });
    try { return NextResponse.json({ ok: true, flow: resolvePending(user.id, id, String(body.id ?? ""), as) }); }
    catch (err) { return NextResponse.json({ error: (err as Error).message }, { status: 400 }); }
  }
  if (body?.action !== "refresh") return NextResponse.json({ error: "알 수 없는 요청" }, { status: 400 });
  return startJob(refreshJobs, user.id, "refresh", async () => {
    const r = await refreshHistory(user.id, { kis: kisReaders(user) });
    return { warnings: r.warnings };
  }, { errStatus: () => 400 });
}
