import { NextResponse } from "next/server";
import { requireUser } from "@/lib/settings/auth";
import { kst } from "@/lib/auto/time";
import { addIndices, type DataResponse } from "@/lib/data/server";
import type { IndexBars } from "@/lib/engine/metrics";
import { namedJobs, pollJob, startJob } from "@/lib/server/jobReply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const jobs = namedJobs<{ indices: IndexBars[]; warnings: string[] }>("dashboard-indices");

/** 누적 수익률 비교용 S&P 500(원화)·KOSPI 일봉. 처음 받을 때 오래 걸릴 수 있어 작업으로 (?job= 이어 묻기) */
export async function GET(req: Request) {
  const { user, denied } = requireUser(req);
  if (denied) return NextResponse.json({ error: denied[1] }, { status: denied[0] });
  const q = new URL(req.url).searchParams;
  const job = q.get("job");
  if (job) return pollJob(jobs, user.id, job);
  const start = q.get("start") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return NextResponse.json({ error: "시작일 형식 오류" }, { status: 400 });
  const end = kst().date;
  const from = new Date(Date.parse(start) - 14 * 864e5).toISOString().slice(0, 10);
  return startJob(jobs, user.id, `indices:${from}`, async () => {
    const out = { data: {}, names: {}, benchmark: null, warnings: [] } as unknown as DataResponse;
    await addIndices(out, { source: "naver", start: from, end });
    return { indices: out.indices ?? [], warnings: out.warnings };
  });
}
