"use client";

import { useCallback, useEffect, useState } from "react";
import Info from "@/components/Info";
import { fetchJob } from "@/lib/client/fetchData";
import type { DayInfo } from "@/lib/market/holidays";

const kstTime = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

interface CalendarView {
  markets: { market: "KR" | "US"; today: DayInfo; upcoming: DayInfo[] }[];
  krFetchedAt: string | null; krError: string | null; krBy?: string | null;
  usFetchedAt?: string | null; usError?: string | null; usBy?: string | null; extra: { KR: string[]; US: string[] }; late: string[];
}

const MK = { KR: "한국", US: "미국" } as const;
const DOWS = "일월화수목금토";
const dayLabel = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}(${DOWS[new Date(`${d}T00:00:00Z`).getUTCDay()]})`;
const dayNote = (t: DayInfo) => (t.openAt ? `${t.openAt} 개장${t.closeAt ? `·${t.closeAt} 마감` : ""}` : t.closeAt ? `${t.closeAt} 조기 마감` : t.name ?? "휴장");

function HolidayCard({ cal, owner, busy, onSave, onRefresh }: {
  cal: CalendarView; owner: boolean; busy: boolean;
  onSave: (v: { KR: string; US: string; late: string }) => void; onRefresh: () => void;
}) {
  const [extra, setExtra] = useState({ KR: cal.extra.KR.join(", "), US: cal.extra.US.join(", "), late: cal.late.join(", ") });
  return (
    <div className="card">
      <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>휴장일
        <Info>휴장일에는 아침 주문·장중 매도를 하지 않습니다. 한국·미국 장 운영(휴장일·개장·마감 시각)을 하루 한 번 토스증권에서 받고, 안 되면 한국투자증권(한국 휴장일만)에서 받습니다. 둘 다 못 받은 날은 한국 공휴일·NYSE 규칙으로 판단합니다. 갑작스러운 임시 휴장은 아래에 직접 넣으세요. 한국 장이 09:01 에도 거래가 없으면(수능일·전산 장애) 그날은 10:00 개장·16:30 마감으로 보고 체결 확인·취소·감시를 늦춥니다. 미리 아는 날은 "늦게 여는 날"에 넣으세요.</Info>
      </h2>
      {cal.markets.map((m) => (
        <div key={m.market} style={{ marginBottom: 8 }}>
          <p style={{ margin: "4px 0" }}><b>{MK[m.market]}</b> 오늘 {m.today.open ? (m.today.closeAt || m.today.openAt ? `장 열림 · ${dayNote(m.today)}` : "장 열림") : `휴장${m.today.name ? ` · ${m.today.name}` : ""}`}</p>
          <p className="help" style={{ margin: 0 }}>{m.upcoming.length ? m.upcoming.slice(0, 6).map((t) => `${dayLabel(t.date)} ${dayNote(t)}`).join(" · ") : "45일 안에 휴장일 없음"}</p>
        </div>
      ))}
      <p className="help">{cal.krError ? cal.krError : cal.krFetchedAt ? `한국 장 운영 조회 ${kstTime(cal.krFetchedAt)}${cal.krBy ? ` (${cal.krBy})` : ""}` : "한국 휴장일은 아직 조회 전입니다."}</p>
      <p className="help">{cal.usError ? cal.usError : cal.usFetchedAt ? `미국 장 운영 조회 ${kstTime(cal.usFetchedAt)}${cal.usBy ? ` (${cal.usBy})` : ""}` : "미국은 NYSE 휴장·조기 마감 규칙으로 판단합니다."}</p>
      {owner && (
        <>
          <div className="row" style={{ marginTop: 8 }}>
            <label className="f">한국 임시 휴장일<input value={extra.KR} placeholder="2026-12-30" onChange={(e) => setExtra({ ...extra, KR: e.target.value })} /></label>
            <label className="f">미국 임시 휴장일<input value={extra.US} placeholder="2026-12-24" onChange={(e) => setExtra({ ...extra, US: e.target.value })} /></label>
          </div>
          <label className="f" style={{ marginTop: 8 }}>한국 늦게 여는 날 (10:00~16:30)<input value={extra.late} placeholder="2027-11-18" onChange={(e) => setExtra({ ...extra, late: e.target.value })} /></label>
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            <button disabled={busy} onClick={() => onSave(extra)}>저장</button>
            <button disabled={busy} onClick={onRefresh}>휴장일 다시 받기</button>
          </div>
        </>
      )}
    </div>
  );
}

interface ScheduleView { owner: boolean; eveningTime: string; times: { morning: string; cutoff: string }; calendar: CalendarView }

const post = (body: unknown) => fetchJob<ScheduleView>("/api/auto/schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 휴장일·실행 시각 카드 (모든 계좌 공통) */
export default function ScheduleCards() {
  const [v, setV] = useState<ScheduleView | null>(null);
  const [time, setTime] = useState("");
  const [mt, setMt] = useState({ morning: "", cutoff: "" });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");

  const apply = (j: ScheduleView) => { setV(j); setTime(j.eveningTime); setMt(j.times); };
  const load = useCallback(async () => {
    const r = await fetch("/api/auto/schedule", { cache: "no-store" });
    if (r.ok) apply(await r.json());
  }, []);
  useEffect(() => { load().catch(() => setError("휴장일·실행 시각을 읽지 못했습니다")); }, [load]);

  const act = async (name: string, body: unknown, done: string) => {
    setBusy(name); setError(""); setMsg("");
    try { apply(await post(body)); setMsg(done); }
    catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };

  if (!v) return null;
  return (
    <>
      <HolidayCard key={JSON.stringify([v.calendar.extra, v.calendar.late])} cal={v.calendar} owner={v.owner} busy={!!busy}
        onSave={(x) => act("holidays", { action: "holidays", ...x }, "휴장일 설정을 저장했습니다.")}
        onRefresh={() => act("holidaysRefresh", { action: "holidaysRefresh" }, "한국 휴장일을 새로 받았습니다.")} />
      {v.owner && (
        <div className="card">
          <h2>실행 시각<Info>모든 계좌에 적용됩니다. 저녁 계산은 16:00 이후로 정하세요. 아침 주문은 09:00 전에 내면 시가에 체결되어 백테스트와 같습니다.</Info></h2>
          <div className="row">
            <label className="f">저녁 계산<input value={time} placeholder="18:00" onChange={(e) => setTime(e.target.value)} /></label>
            <button style={{ alignSelf: "end" }} disabled={!!busy} onClick={() => act("time", { action: "time", eveningTime: time }, "계산 시각을 바꿨습니다.")}>저장</button>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <label className="f">아침 주문<input value={mt.morning} placeholder="08:40" onChange={(e) => setMt({ ...mt, morning: e.target.value })} /></label>
            <label className="f">미체결 취소<input value={mt.cutoff} placeholder="10:00" onChange={(e) => setMt({ ...mt, cutoff: e.target.value })} /></label>
          </div>
          <button style={{ marginTop: 8 }} disabled={!!busy} onClick={() => act("times", { action: "times", morningTime: mt.morning, cutoffTime: mt.cutoff }, "아침 시각을 바꿨습니다.")}>저장</button>
        </div>
      )}
      {(error || msg) && <div className="wide">{error ? <div className="error">{error}</div> : <span className="saved">✓ {msg}</span>}</div>}
    </>
  );
}
