"use client";

import { useEffect, useState } from "react";
import type { AccountSummary } from "@/lib/accounts/list";
import Info from "@/components/Info";

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const pct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;

/**
 * 내 계좌 목록 (자동·수동 함께). onPick 이 있으면 그 화면 안에서 고르고, 없으면 그 계좌 화면으로 이동.
 * reload 가 바뀌면 다시 읽음.
 */
export default function AccountList({ current, onPick, onAdd, reload = 0 }: { current?: string; onPick?: (id: string) => void; onAdd?: () => void; reload?: number }) {
  const [list, setList] = useState<AccountSummary[] | null>(null);
  useEffect(() => {
    fetch("/api/accounts", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => setList(j?.accounts ?? [])).catch(() => setList([]));
  }, [reload]);
  const [sorting, setSorting] = useState(false);
  const [err, setErr] = useState("");
  const move = (i: number, d: number) => setList((l) => {
    if (!l || i + d < 0 || i + d >= l.length) return l;
    const n = [...l];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    return n;
  });
  const done = async () => {
    setErr("");
    try {
      const r = await fetch("/api/accounts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: (list ?? []).map((a) => a.id) }) });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error ?? `저장 실패 (${r.status})`);
      setList(j?.accounts ?? list);
      setSorting(false);
    } catch (e) { setErr((e as Error).message); }
  };
  const go = (a: AccountSummary) => {
    if (a.id === current) return;
    if (onPick) onPick(a.id); else window.location.href = a.href;
  };
  return (
    <div className="card">
      <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>내 계좌
        <Info>자동: 앱이 증권사(한국투자증권·토스증권)에 직접 주문합니다. 직접: 저녁 계산의 안내를 보고 증권사 앱에서 주문한 뒤 체결을 기록합니다. 수익률은 입금·출금을 뺀 누적 수익률입니다.</Info>
        <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          {list && list.length > 1 && (sorting
            ? <button style={{ fontWeight: 600 }} onClick={done}>완료</button>
            : <button style={{ fontWeight: 400 }} onClick={() => setSorting(true)}>순서 바꾸기</button>)}
          {onAdd && !sorting && <button style={{ fontWeight: 400 }} onClick={onAdd}>+ 수동 계좌 추가</button>}
        </span>
      </h2>
      {!list ? <p className="help">불러오는 중…</p> : !list.length ? <p className="help">아직 계좌가 없습니다. 자동 매매 계좌(한국투자증권·토스증권)는 <a href="/settings">설정</a>에서 연결합니다.</p> : (
        <div style={{ display: "grid", gap: 6 }}>
          {err && <p className="help" style={{ color: "var(--bad)", margin: 0 }}>{err}</p>}
          {sorting ? list.map((a, i) => (
            <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", border: "1px solid var(--border)", borderRadius: 8 }}>
              <b style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</b>
              <button aria-label={`${a.name} 위로`} disabled={i === 0} onClick={() => move(i, -1)} style={{ width: 36, padding: "4px 0" }}>↑</button>
              <button aria-label={`${a.name} 아래로`} disabled={i === list.length - 1} onClick={() => move(i, 1)} style={{ width: 36, padding: "4px 0" }}>↓</button>
            </div>
          )) : list.map((a) => (
            <button key={a.id} onClick={() => go(a)} aria-current={a.id === current ? "true" : undefined}
              style={{ textAlign: "left", display: "grid", gap: 2, borderColor: a.id === current ? "var(--accent)" : undefined }}>
              <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <b>{a.name}</b>
                <span className="help" style={{ margin: 0 }}>{a.mode === "auto" ? "자동 주문" : `${a.broker} · 직접 주문`}</span>
                {a.ret != null && <span style={{ marginLeft: "auto", fontSize: 12, fontWeight: 600, color: a.ret >= 0 ? "var(--bad)" : "var(--accent)" }}>{pct(a.ret)}</span>}
              </span>
              <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                {a.total != null ? won(a.total) : "잔고 미확인"} · {a.plan ? `${a.plan.label}${a.plan.enabled ? "" : " (꺼짐)"}` : "전략 없음"}{a.todo ? ` · 할 일 ${a.todo}건` : ""}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
