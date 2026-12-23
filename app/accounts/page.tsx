"use client";

import { useEffect, useState } from "react";
import AutoAccount from "@/components/accounts/AutoAccount";
import ManualAccount from "@/components/accounts/ManualAccount";

const KIS = "kis";

/** 계좌 화면 하나: ?id=kis·kis-xxxx·toss-xxxx 는 자동 매매 계좌, 그 밖은 수동 계좌 */
export default function AccountsPage() {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.has("add")) return setId("");
    const want = q.get("id");
    if (want) return setId(want);
    fetch("/api/accounts", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      .then((j) => setId(j?.accounts?.[0]?.id ?? "")).catch(() => setId(""));
  }, []);
  const go = (next: string) => {
    try { window.history.pushState(null, "", `/accounts?id=${next}`); } catch { /* 주소만 못 바꿈 */ }
    setId(next);
  };
  useEffect(() => {
    const back = () => setId(new URLSearchParams(window.location.search).get("id") ?? "");
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  if (id === null) return null;
  return id === KIS || /^(kis|toss)-[a-z0-9]+$/.test(id) ? <AutoAccount key={id} acct={id} onSwitch={go} onAdd={() => { window.location.href = "/accounts?add=1"; }} /> : <ManualAccount key="manual" onSwitch={go} />;
}
