import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { deskEventGuard, guardStatus } from "@/server/auth/request";
import { clientIp, rateLimit } from "@/server/auth/rateLimit";
import { eventService } from "@/server/services/event.service";
import { registrationService } from "@/server/services/registration.service";
import { createUpiLink, zohoPayEnabled } from "@/server/services/payment.service";
import { upiPaymentLinkSchema } from "@/server/validators/registration.validator";

export const dynamic = "force-dynamic";

/** Whether Zoho UPI collection is set up. When false the desk types the UTR. */
export async function GET(req: NextRequest) {
  const denied = await deskEventGuard(req);
  if (denied) return NextResponse.json({ success: false, error: denied }, { status: guardStatus(denied) });
  return NextResponse.json({ success: true, data: { enabled: zohoPayEnabled() } });
}

/** Creates a UPI payment link for the amount this person owes (computed here, not by the browser). */
export async function POST(req: NextRequest) {
  if (!zohoPayEnabled()) {
    return NextResponse.json({ success: false, error: "Zoho Payments is not set up." }, { status: 503 });
  }

  let input;
  try {
    input = upiPaymentLinkSchema.parse(await req.json());
  } catch (err) {
    const msg = err instanceof ZodError ? err.issues.map((i) => i.message).join("; ") : "Invalid request.";
    return NextResponse.json({ success: false, error: msg }, { status: 400 });
  }

  const denied = await deskEventGuard(req, input.eventId, true);
  if (denied) return NextResponse.json({ success: false, error: denied }, { status: guardStatus(denied) });

  const limited = rateLimit(`upi-link:${clientIp(req.headers)}`, 30, 60 * 1000);
  if (!limited.allowed) {
    return NextResponse.json({ success: false, error: "Too many requests. Wait a minute." }, { status: 429 });
  }

  try {
    const event = await eventService.getEventById(input.eventId);
    if (!event || !event.is_active) {
      return NextResponse.json({ success: false, error: "This event is not open for check-in." }, { status: 400 });
    }
    const { totalAmount } = await registrationService.quoteCharge(input);
    if (totalAmount <= 0) {
      return NextResponse.json({ success: false, error: "Nothing to pay." }, { status: 400 });
    }
    const link = await createUpiLink({
      eventId: input.eventId,
      eventName: event.event_name,
      amount: totalAmount,
      graduatingYear: input.graduatingYear,
    });
    return NextResponse.json({ success: true, data: link }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not create the UPI payment.";
    return NextResponse.json({ success: false, error: msg }, { status: 502 });
  }
}
