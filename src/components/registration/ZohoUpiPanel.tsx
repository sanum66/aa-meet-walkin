"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, Keyboard, Loader2, RefreshCw } from "lucide-react";
import { Button, Card, Field, Input, Notice, api, inr } from "@/components/ui";

export interface UpiLink {
  linkId: string;
  url: string;
  amount: number;
  status: "active" | "paid" | "canceled" | "expired";
  paid: boolean;
}

interface QuoteInput {
  eventId: number;
  email: string;
  mobile: string;
  memberLoginId: string | null;
  graduatingYear: number;
  voluntaryContribution: number;
}

const POLL_MS = 3000;

/**
 * Review step, UPI through Zoho Payments: shows a QR for the exact total and
 * waits until Zoho reports it paid. If Zoho does not work, the volunteer
 * switches to typing the last 4 digits of the UPI reference (UTR).
 */
export function ZohoUpiPanel({
  quote,
  total,
  link,
  onLinkChange,
  manual,
  onManualChange,
  utrLast4,
  onUtrChange,
}: {
  quote: QuoteInput;
  total: number;
  link: UpiLink | null;
  onLinkChange: (link: UpiLink | null) => void;
  manual: boolean;
  onManualChange: (manual: boolean) => void;
  utrLast4: string;
  onUtrChange: (utr: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linkRef = useRef(link);
  linkRef.current = link;

  const qs = `eventId=${quote.eventId}`;

  const cancel = useCallback(
    (l: UpiLink | null) => {
      if (l && !l.paid) {
        fetch(`/api/payments/upi/${l.linkId}?${qs}`, { method: "DELETE" }).catch(() => undefined);
      }
    },
    [qs]
  );

  const create = useCallback(async () => {
    setCreating(true);
    setError(null);
    cancel(linkRef.current);
    onLinkChange(null);
    try {
      const { data } = await api<{ data: UpiLink }>("/api/payments/upi", { method: "POST", json: quote });
      onLinkChange(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the UPI payment.");
    } finally {
      setCreating(false);
    }
    // quote is rebuilt every render; its values are what matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancel, onLinkChange, quote.eventId, quote.email, quote.mobile, quote.graduatingYear, quote.voluntaryContribution]);

  // Make a link for the current total (or a new one if the total changed)
  useEffect(() => {
    if (manual || creating) return;
    if (link && (link.paid || (link.status === "active" && Math.round(link.amount) === Math.round(total)))) return;
    if (error) return;
    create();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manual, total, link?.linkId]);

  // Poll until paid / expired / canceled
  useEffect(() => {
    if (manual || !link || link.status !== "active") return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const { data } = await api<{ data: UpiLink }>(`/api/payments/upi/${link.linkId}?${qs}`);
        if (!stopped && (data.status !== link.status || data.paid !== link.paid)) onLinkChange(data);
      } catch {
        // Keep polling; a passing network error should not end the payment
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [manual, link, qs, onLinkChange]);

  const paidMismatch = link?.paid && Math.round(link.amount) !== Math.round(total);

  if (manual) {
    return (
      <Card title="UPI payment" description="Enter the reference from the attendee's UPI app.">
        <div className="space-y-3">
          <Field
            label="Last 4 digits of the UPI reference"
            hint={`After paying ${inr(total)} to the association's UPI, find the reference number (UTR) in the UPI app.`}
          >
            <Input
              required
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              pattern="[0-9]{4}"
              placeholder="0000"
              value={utrLast4}
              onChange={(e) => onUtrChange(e.target.value.replace(/\D/g, "").slice(0, 4))}
              className="font-mono text-lg tracking-[0.4em]"
            />
          </Field>
          <button
            type="button"
            onClick={() => {
              setError(null);
              onManualChange(false);
            }}
            className="text-sm font-medium text-brand-700 hover:underline"
          >
            Try the Zoho UPI QR again
          </button>
        </div>
      </Card>
    );
  }

  return (
    <Card title="UPI payment" description={`Ask the attendee to scan and pay ${inr(total)}.`}>
      <div className="space-y-4">
        {link?.paid && !paidMismatch ? (
          <Notice tone="success">
            <span className="font-semibold">{inr(link.amount)} received through UPI.</span> Confirm the check-in.
          </Notice>
        ) : paidMismatch ? (
          <Notice tone="warning">
            {inr(link!.amount)} was paid, but the total is now {inr(total)}. Change the amounts back, or settle the
            difference and enter the UPI reference.
          </Notice>
        ) : error ? (
          <Notice tone="error">{error}</Notice>
        ) : link?.status === "expired" || link?.status === "canceled" ? (
          <Notice tone="warning">This payment {link.status === "expired" ? "expired" : "was canceled"}. Make a new QR.</Notice>
        ) : null}

        {link && link.status === "active" && (
          <div className="flex flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/payments/upi/${link.linkId}/qr?${qs}`}
              alt={`UPI payment QR code for ${inr(link.amount)}`}
              width={220}
              height={220}
              className="w-56 h-56 rounded-lg border border-line bg-white p-2"
            />
            <div className="flex items-center gap-2 text-sm text-muted" role="status">
              <Loader2 className="w-4 h-4 animate-spin" />
              Waiting for payment of {inr(link.amount)}
            </div>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"
            >
              <ExternalLink className="w-4 h-4" />
              Open the payment page on this device
            </a>
          </div>
        )}

        {creating && (
          <div className="flex items-center justify-center gap-2 text-sm text-muted py-6" role="status">
            <Loader2 className="w-4 h-4 animate-spin" />
            Preparing the UPI QR
          </div>
        )}

        {link?.paid && !paidMismatch ? (
          <div className="flex items-center gap-2 text-sm text-green-700">
            <CheckCircle2 className="w-4 h-4" />
            Paid
          </div>
        ) : (
          <div className="flex flex-wrap gap-2 pt-1">
            {!creating && (error || !link || link.status !== "active") && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setError(null);
                  create();
                }}
              >
                <RefreshCw className="w-4 h-4" />
                Make a new QR
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                cancel(link);
                if (!link?.paid) onLinkChange(null);
                onManualChange(true);
              }}
            >
              <Keyboard className="w-4 h-4" />
              Payment not working? Enter UPI reference
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
