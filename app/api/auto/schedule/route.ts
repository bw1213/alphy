import { NextResponse } from "next/server";
import { requireUser } from "@/lib/settings/auth";
import { OWNER_ID } from "@/lib/settings/userdir";
import { updateSettings } from "@/lib/settings/store";
import { eveningTime, morningTimes } from "@/lib/auto/scheduler";
import { clockOf } from "@/lib/auto/session";
import { cleanHm } from "@/lib/auto/time";
import { cleanDates, extraClosed, lateOpenDays, loadCalendar, refreshCalendar, tradingDay, upcomingClosed } from "@/lib/market/holidays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function calendarView() {
  const c = loadCalendar();
  return {
    markets: (["KR", "US"] as const).map((m) => { const d = clockOf(m).date; return { market: m, today: tradingDay(m, d), upcoming: upcomingClosed(m, d, 45) }; }),
    krFetchedAt: c.krFetchedAt ?? null,
    krError: c.krError ?? null,
    krBy: c.krBy ?? null,
    usFetchedAt: c.usFetchedAt ?? null,
    usError: c.usError ?? null,
    usBy: c.usBy ?? null,
    extra: extraClosed(),
    late: lateOpenDays(),
  };
}

const view = (owner: boolean) => ({ owner, eveningTime: eveningTime(), times: morningTimes(), calendar: calendarView() });

export async function GET(req: Request) {
  const { user, denied } = requireUser(req);
  if (denied) return NextResponse.json({ error: denied[1] }, { status: denied[0] });
  return NextResponse.json(view(user.id === OWNER_ID), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const { user, denied } = requireUser(req);
  if (denied) return NextResponse.json({ error: denied[1] }, { status: denied[0] });
  if (user.id !== OWNER_ID) return NextResponse.json({ error: "관리자만 바꿀 수 있습니다." }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "요청 형식 오류" }, { status: 400 }); }
  try {
    switch (body?.action) {
      case "time": {
        const t = cleanHm(body.eveningTime);
        if (!t || t < "16:00") return NextResponse.json({ error: "16:00~23:59 사이로 넣으세요 (장 마감 뒤 시세가 확정된 다음)." }, { status: 400 });
        updateSettings((s) => { s.auto.eveningTime = t; });
        break;
      }
      case "times": {
        const m = cleanHm(body.morningTime), c = cleanHm(body.cutoffTime);
        if (!m || !c || m < "08:30" || m > "09:50") return NextResponse.json({ error: "주문 시각은 08:30~09:50 사이로 넣으세요 (08:30 전에는 증권사가 주문을 받지 않음)." }, { status: 400 });
        if (c > "10:00" || c <= m) return NextResponse.json({ error: "마감 시각은 주문 시각 뒤, 10:00 까지로 넣으세요." }, { status: 400 });
        updateSettings((s) => { s.auto.morningTime = m; s.auto.cutoffTime = c; });
        break;
      }
      case "holidays": {
        const KR = cleanDates(body.KR), US = cleanDates(body.US), late = cleanDates(body.late);
        updateSettings((s) => { s.auto.extraClosed = { KR, US }; s.auto.lateOpen = late; });
        break;
      }
      case "holidaysRefresh": {
        const c = await refreshCalendar(process.env, { force: true });
        if (c.krError) return NextResponse.json({ error: c.krError }, { status: 502 });
        break;
      }
      default:
        return NextResponse.json({ error: "알 수 없는 요청" }, { status: 400 });
    }
    return NextResponse.json({ ok: true, ...view(true) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
