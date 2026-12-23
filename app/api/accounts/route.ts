import { NextResponse } from "next/server";
import { requireUser } from "@/lib/settings/auth";
import { listAccounts } from "@/lib/accounts/list";
import { saveOrder } from "@/lib/accounts/order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 내 계좌 목록 (자동 매매 + 수동 계좌) */
export async function GET(req: Request) {
  const { user, denied } = requireUser(req);
  if (denied) return NextResponse.json({ error: denied[1] }, { status: denied[0] });
  return NextResponse.json({ accounts: listAccounts(user) }, { headers: { "Cache-Control": "no-store" } });
}

/** 계좌 순서 저장: { order: [id, ...] } */
export async function PUT(req: Request) {
  const { user, denied } = requireUser(req);
  if (denied) return NextResponse.json({ error: denied[1] }, { status: denied[0] });
  try {
    const body = await req.json();
    saveOrder(body?.order, user.id);
    return NextResponse.json({ accounts: listAccounts(user) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
