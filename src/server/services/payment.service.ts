import { supabaseAdmin as client } from "../config/supabase";
import {
  ZohoPayError,
  ZohoPaymentLink,
  cancelPaymentLink,
  createUpiPaymentLink,
  getPaymentLink,
  isZohoPayConfigured,
  metaValue,
  rupees,
  successfulPaymentId,
} from "../payments/zoho";

export interface UpiLinkView {
  linkId: string;
  url: string;
  amount: number;
  status: ZohoPaymentLink["status"];
  paid: boolean;
}

function view(link: ZohoPaymentLink): UpiLinkView {
  return {
    linkId: link.payment_link_id,
    url: link.url,
    amount: Number(link.amount),
    status: link.status,
    paid: link.status === "paid",
  };
}

export const zohoPayEnabled = isZohoPayConfigured;

/** Creates a UPI-only Zoho payment link for an amount the server computed. */
export async function createUpiLink(params: {
  eventId: number;
  eventName: string;
  amount: number;
  graduatingYear: number;
}): Promise<UpiLinkView> {
  if (params.amount <= 0) throw new Error("Nothing to pay.");
  // Alphanumeric only; unique per attempt
  const referenceId = `IRTTAA${params.eventId}T${Date.now()}`;
  const link = await createUpiPaymentLink({
    amount: params.amount,
    description: `${params.eventName} - entry (${params.graduatingYear} batch)`,
    referenceId,
    // No personal data in meta_data (Zoho's guidance)
    meta: { event_id: String(params.eventId), amount: rupees(params.amount) },
  });
  return view(link);
}

/** Link status for the desk screen. Only links made for this event are returned. */
export async function upiLinkStatus(linkId: string, eventId: number): Promise<UpiLinkView> {
  const link = await getPaymentLink(linkId);
  if (metaValue(link, "event_id") !== String(eventId)) {
    throw new Error("This payment does not belong to the published event.");
  }
  return view(link);
}

/** Best effort: stop an unpaid link from being paid after the desk gave up on it. */
export async function cancelUpiLink(linkId: string, eventId: number): Promise<void> {
  const link = await getPaymentLink(linkId);
  if (metaValue(link, "event_id") !== String(eventId)) {
    throw new Error("This payment does not belong to the published event.");
  }
  if (link.status === "active") await cancelPaymentLink(linkId);
}

/**
 * Called on check-in. Confirms with Zoho that the link was paid in full, for
 * this event, and has not already been used for another check-in.
 */
export async function verifyZohoUpiPayment(
  linkId: string,
  eventId: number,
  expectedAmount: number
): Promise<{ linkId: string; paymentId: string | null }> {
  let link: ZohoPaymentLink;
  try {
    link = await getPaymentLink(linkId);
  } catch (err) {
    const why = err instanceof ZohoPayError ? err.message : "Zoho Payments is unavailable.";
    throw new Error(`Could not confirm the UPI payment: ${why} Enter the UPI reference instead.`);
  }

  if (metaValue(link, "event_id") !== String(eventId)) {
    throw new Error("This UPI payment was made for a different event.");
  }
  if (link.status !== "paid") {
    throw new Error("The UPI payment has not been received yet.");
  }
  if (rupees(link.amount) !== rupees(expectedAmount)) {
    throw new Error(
      `The amount paid (₹${rupees(link.amount)}) does not match the total (₹${rupees(expectedAmount)}). Go back and check the amount.`
    );
  }

  // One paid link, one check-in. The unique index in migration 004 also enforces this.
  const { data, error } = await client
    .from("event_registrations")
    .select("registration_id, full_name")
    .eq("zoho_payment_link_id", linkId)
    .maybeSingle();
  if (error) {
    console.error("[zoho-pay] duplicate check failed:", error.message);
    throw new Error(
      "The database is missing the Zoho payment columns. Run data/DataBase_design/004_zoho_payments.sql, or enter the UPI reference instead."
    );
  }
  if (data) {
    throw new Error(`This UPI payment was already used to check in ${data.full_name}.`);
  }

  return { linkId, paymentId: successfulPaymentId(link) };
}
