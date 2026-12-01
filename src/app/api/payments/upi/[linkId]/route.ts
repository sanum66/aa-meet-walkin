import { NextRequest, NextResponse } from "next/server";
import { deskEventGuard, guardStatus } from "@/server/auth/request";
import { cancelUpiLink, upiLinkStatus } from "@/server/services/payment.service";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ linkId: string }> };

async function guard(req: NextRequest, linkId: string) {
  const eventId = Number(new URL(req.url).searchParams.get("eventId"));
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(linkId) || !eventId) {
    return { error: NextResponse.json({ success: false, error: "Invalid request." }, { status: 400 }) };
  }
  const denied = await deskEventGuard(req, eventId, true);
  if (denied) {
    return { error: NextResponse.json({ success: false, error: denied }, { status: guardStatus(denied) }) };
  }
  return { eventId };
}

/** Polled by the desk while the attendee pays. */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { linkId } = await params;
  const g = await guard(req, linkId);
  if (g.error) return g.error;
  try {
    return NextResponse.json({ success: true, data: await upiLinkStatus(linkId, g.eventId) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not check the payment.";
    return NextResponse.json({ success: false, error: msg }, { status: 502 });
  }
}

/** Cancels an unpaid link when the desk switches to manual UTR entry or cash. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { linkId } = await params;
  const g = await guard(req, linkId);
  if (g.error) return g.error;
  try {
    await cancelUpiLink(linkId, g.eventId);
    return NextResponse.json({ success: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not cancel the payment.";
    return NextResponse.json({ success: false, error: msg }, { status: 502 });
  }
}
