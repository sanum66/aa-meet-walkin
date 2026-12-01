import { NextRequest, NextResponse } from "next/server";
import { deskEventGuard, guardStatus } from "@/server/auth/request";
import { getPaymentLinkQr } from "@/server/payments/zoho";

export const dynamic = "force-dynamic";

/** QR code (PNG) of the payment link, proxied so the Zoho token stays on the server. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ linkId: string }> }) {
  const { linkId } = await params;
  const eventId = Number(new URL(req.url).searchParams.get("eventId"));
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(linkId) || !eventId) {
    return NextResponse.json({ success: false, error: "Invalid request." }, { status: 400 });
  }
  const denied = await deskEventGuard(req, eventId, true);
  if (denied) return NextResponse.json({ success: false, error: denied }, { status: guardStatus(denied) });
  try {
    const png = await getPaymentLinkQr(linkId);
    return new NextResponse(png, {
      headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=300" },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not load the QR code.";
    return NextResponse.json({ success: false, error: msg }, { status: 502 });
  }
}
