/**
 * Zoho Payments (India) client - server only.
 *
 * Used to collect UPI payments at the venue desk through a Payment Link that
 * only allows UPI (QR on the desk screen, or UPI app intent on the payer's phone).
 * Docs: https://www.zoho.com/in/payments/api/v1/payment-links
 *
 * Needs these environment variables (see .env.example):
 *   ZOHO_PAY_ACCOUNT_ID, ZOHO_PAY_CLIENT_ID, ZOHO_PAY_CLIENT_SECRET, ZOHO_PAY_REFRESH_TOKEN
 * When any of them is missing the integration is off and the desk falls back
 * to typing the last 4 digits of the UPI reference (UTR).
 */

const API_URL = (process.env.ZOHO_PAY_API_URL || "https://payments.zoho.in/api/v1").replace(/\/$/, "");
const ACCOUNTS_URL = (process.env.ZOHO_PAY_ACCOUNTS_URL || "https://accounts.zoho.in").replace(/\/$/, "");
const REQUEST_TIMEOUT_MS = 15_000;

export class ZohoPayError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "ZohoPayError";
  }
}

function env() {
  return {
    accountId: process.env.ZOHO_PAY_ACCOUNT_ID?.trim() || "",
    clientId: process.env.ZOHO_PAY_CLIENT_ID?.trim() || "",
    clientSecret: process.env.ZOHO_PAY_CLIENT_SECRET?.trim() || "",
    refreshToken: process.env.ZOHO_PAY_REFRESH_TOKEN?.trim() || "",
  };
}

export function isZohoPayConfigured(): boolean {
  const e = env();
  return Boolean(e.accountId && e.clientId && e.clientSecret && e.refreshToken);
}

/* ------------------------------------------------------------ access token */

let cachedToken: { value: string; expiresAt: number } | null = null;
let pendingToken: Promise<string> | null = null;

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new ZohoPayError(timedOut ? "Zoho Payments did not respond in time." : "Could not reach Zoho Payments.");
  }
}

async function refreshAccessToken(): Promise<string> {
  const e = env();
  const body = new URLSearchParams({
    refresh_token: e.refreshToken,
    client_id: e.clientId,
    client_secret: e.clientSecret,
    grant_type: "refresh_token",
  });
  const res = await fetchWithTimeout(`${ACCOUNTS_URL}/oauth/v2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !json.access_token) {
    console.error("[zoho-pay] token refresh failed:", res.status, json.error);
    throw new ZohoPayError("Zoho Payments sign-in failed. Check the Zoho client ID, secret and refresh token.", res.status);
  }
  const lifetimeSec = Number(json.expires_in) || 3600;
  // Refresh a few minutes early so a token never expires mid-request
  cachedToken = { value: json.access_token, expiresAt: Date.now() + Math.max(60, lifetimeSec - 300) * 1000 };
  return json.access_token;
}

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  if (!pendingToken) {
    pendingToken = refreshAccessToken().finally(() => {
      pendingToken = null;
    });
  }
  return pendingToken;
}

async function zohoFetch(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  if (!isZohoPayConfigured()) throw new ZohoPayError("Zoho Payments is not set up.");
  const token = await accessToken();
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetchWithTimeout(`${API_URL}${path}${sep}account_id=${encodeURIComponent(env().accountId)}`, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
      Authorization: `Zoho-oauthtoken ${token}`,
    },
  });
  if (res.status === 401 && !retried) {
    cachedToken = null;
    return zohoFetch(path, init, true);
  }
  return res;
}

async function zohoJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await zohoFetch(path, init);
  const json = (await res.json().catch(() => ({}))) as { code?: number; message?: string } & T;
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    console.error("[zoho-pay]", init.method || "GET", path, res.status, json.code, json.message);
    throw new ZohoPayError(json.message || `Zoho Payments request failed (${res.status}).`, res.status);
  }
  return json;
}

/* ------------------------------------------------------------ payment links */

export type PaymentLinkStatus = "active" | "paid" | "canceled" | "expired";

export interface ZohoPaymentLink {
  payment_link_id: string;
  url: string;
  status: PaymentLinkStatus;
  amount: string;
  amount_paid?: string;
  currency: string;
  reference_id?: string;
  expires_at?: string;
  meta_data?: { key: string; value: string }[];
  payments?: { payment_id: string; amount?: string; status?: string; type?: string; date?: number }[];
}

export interface CreateUpiLinkInput {
  amount: number;
  description: string;
  referenceId: string;
  meta: Record<string, string>;
}

/** Amount in rupees with exactly two decimals ("500.00"); Zoho returns amounts as strings. */
export function rupees(amount: number | string): string {
  return (Math.round(Number(amount) * 100) / 100).toFixed(2);
}

/** Creates a UPI-only payment link. The payer is not emailed or texted. */
export async function createUpiPaymentLink(input: CreateUpiLinkInput): Promise<ZohoPaymentLink> {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const json = await zohoJson<{ payment_links: ZohoPaymentLink }>("/paymentlinks", {
    method: "POST",
    body: JSON.stringify({
      amount: Number(rupees(input.amount)),
      currency: "INR",
      description: input.description.slice(0, 500),
      reference_id: input.referenceId.slice(0, 100),
      expires_at: tomorrow,
      notify_customer: { email: false, sms: false },
      configurations: {
        allowed_payment_methods: ["upi"],
        payment_method_options: { upi: { allowed_payment_channels: ["qr", "intent"] } },
      },
      meta_data: Object.entries(input.meta)
        .slice(0, 5)
        .map(([key, value]) => ({ key: key.slice(0, 20), value: value.slice(0, 500) })),
    }),
  });
  return json.payment_links;
}

export async function getPaymentLink(paymentLinkId: string): Promise<ZohoPaymentLink> {
  const json = await zohoJson<{ payment_links: ZohoPaymentLink }>(`/paymentlinks/${encodeURIComponent(paymentLinkId)}`);
  return json.payment_links;
}

/** Cancels an unpaid link so it cannot be paid later. Cannot be undone. */
export async function cancelPaymentLink(paymentLinkId: string): Promise<void> {
  await zohoJson(`/paymentlinks/${encodeURIComponent(paymentLinkId)}/cancel`, { method: "PUT" });
}

/** PNG QR code for the payment link. */
export async function getPaymentLinkQr(paymentLinkId: string): Promise<ArrayBuffer> {
  const res = await zohoFetch(`/paymentlinks/${encodeURIComponent(paymentLinkId)}/qrcode`);
  if (!res.ok) throw new ZohoPayError(`Could not load the QR code (${res.status}).`, res.status);
  return res.arrayBuffer();
}

export function metaValue(link: ZohoPaymentLink, key: string): string | undefined {
  return link.meta_data?.find((m) => m.key === key)?.value;
}

/** The successful payment on a paid link, if Zoho lists it. */
export function successfulPaymentId(link: ZohoPaymentLink): string | null {
  const ok = link.payments?.find((p) => !p.status || /succe|paid/i.test(p.status));
  return ok?.payment_id ?? null;
}
