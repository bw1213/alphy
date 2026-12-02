import { NextResponse } from "next/server";
import { marketReport } from "@/lib/diag/market";
import { DENIED, diagAccess } from "@/lib/diag/guard";
import { namedJobs, pollJob, startJob } from "@/lib/server/jobReply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const jobs = namedJobs<Awaited<ReturnType<typeof marketReport>>>("diag-market");

/** 시장 정보 출처별 실제 호출 점검 (조회만). ?since=2000-01-01. 오래 걸리면 202 { job } → ?job=<id> 로 이어서 물어봄 */
export async function GET(req: Request) {
  if (!diagAccess(req)) return NextResponse.json(DENIED, { status: 401 });
  const q = new URL(req.url).searchParams;
  const id = q.get("job");
  if (id) return pollJob(jobs, "diag", id);
  const since = q.get("since");
  return startJob(jobs, "diag", JSON.stringify([since]), () => marketReport({ since }));
}
