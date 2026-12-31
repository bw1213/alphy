"use client";

import { useCallback, useEffect, useState } from "react";
import Info from "@/components/Info";
import { fetchJob } from "@/lib/client/fetchData";
import type { TgState } from "@/components/accounts/AccountParts";

const post = (url: string, body: unknown) => fetchJob(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export default function TelegramSettingsCard() {
  const [tg, setTg] = useState<TgState | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    const r = await fetch("/api/telegram", { cache: "no-store" });
    if (r.ok) setTg(await r.json());
  }, []);
  useEffect(() => { load().catch(() => setError("텔레그램 상태를 읽지 못했습니다")); }, [load]);
  const act = async (name: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(name); setError(""); setMsg("");
    try { await fn(); if (done) setMsg(done); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };
  return <TelegramCard tg={tg} busy={busy} act={act} post={post} error={error} msg={msg} />;
}

function TelegramCard({ tg, busy, act, post, error, msg }: {
  tg: TgState | null; busy: string; act: (name: string, fn: () => Promise<unknown>, done?: string) => Promise<unknown>;
  post: (url: string, body: unknown) => Promise<unknown>; error: string; msg: string;
}) {
  const [token, setToken] = useState("");
  return (
    <div className="card">
      <h2>텔레그램 알림</h2>
      {error && <div className="error">{error}</div>}
      {msg && <p className="help" style={{ color: "var(--good)" }}>{msg}</p>}
      {!tg ? <p className="help">확인 중…</p> : (
        <>
          {tg.owner && (
            <div style={{ marginBottom: 12 }}>
              <p className="help" style={{ marginTop: 0 }}>관리자 봇: {tg.botSet ? <span className="badge ok">@{tg.bot} 연결됨</span> : <span className="badge no">봇 없음</span>}<Info>@BotFather 에서 /newbot 으로 받은 토큰을 넣으세요.</Info></p>
              <div className="row">
                <input type="password" placeholder={tg.botSet ? "새 토큰으로 바꾸기 (비우고 저장하면 해제)" : "봇 토큰 (123456:ABC…)"} value={token} onChange={(e) => setToken(e.target.value)} />
                <button disabled={!!busy} onClick={() => act("token", () => post("/api/telegram", { action: "token", token }), token ? "봇을 연결했습니다." : "봇 연결을 해제했습니다.").then(() => setToken(""))}>{busy === "token" ? "확인 중…" : "봇 저장"}</button>
              </div>
            </div>
          )}
          {!tg.botSet ? <p className="help">관리자가 봇을 연결해야 합니다.</p> : tg.linked ? (
            <>
              <p style={{ fontSize: 13, margin: 0 }}>내 알림: <span className="badge ok">연결됨</span> {tg.chatName}</p>
              <div className="btns" style={{ marginTop: 8 }}>
                <button disabled={!!busy} onClick={() => act("test", () => post("/api/telegram", { action: "test" }), "시험 알림을 보냈습니다.")}>시험 알림</button>
                <button disabled={!!busy} onClick={() => act("unlink", () => post("/api/telegram", { action: "unlink" }), "연결을 끊었습니다.")}>연결 끊기</button>
              </div>
            </>
          ) : (
            <>
              <ol style={{ fontSize: 13, paddingLeft: 18, margin: 0, lineHeight: 1.8 }}>
                <li><button disabled={!!busy} onClick={() => act("code", () => post("/api/telegram", { action: "code" }))}>연결 코드 만들기</button></li>
                {tg.code && <li>텔레그램에서 <a href={`https://t.me/${tg.bot}?start=${tg.code}`} target="_blank" rel="noreferrer">@{tg.bot}</a> 을 열고 <b>시작(Start)</b>을 누르거나 <code>{tg.code}</code> 를 보내세요.</li>}
                {tg.code && <li><button disabled={!!busy} onClick={() => act("verify", () => post("/api/telegram", { action: "verify" }), "텔레그램을 연결했습니다.")}>{busy === "verify" ? "확인 중…" : "보냈어요, 확인"}</button></li>}
              </ol>
              <p className="help">코드는 30분 동안 쓸 수 있습니다.</p>
            </>
          )}
        </>
      )}
    </div>
  );
}
