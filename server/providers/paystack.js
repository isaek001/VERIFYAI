// Paystack payments — the verification-fee gate.
//
// Only two calls are needed: initialize a transaction (the browser then
// opens the Paystack popup with its access code) and verify that transaction
// server-side before any official result is fetched. The secret key never
// leaves the server.
//
// Docs: https://paystack.com/docs/api/transaction/
// Amounts are integers in kobo (₦8,000 = 800000).

import { config } from "../config.js";

const BASE = "https://api.paystack.co";

async function call(path, { method = "GET", body } = {}) {
  if (!config.paystackSecretKey) {
    return { ok: false, reason: "not-configured", message: "Paystack is not configured on the server." };
  }

  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.paystackSecretKey}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    return { ok: false, reason: "network", message: `Could not reach Paystack (${e.message}).` };
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || json?.status === false) {
    return {
      ok: false,
      reason: "bad-response",
      status: res.status,
      message: json?.message || `Paystack responded with HTTP ${res.status}.`,
    };
  }
  return { ok: true, data: json?.data ?? null };
}

// POST /transaction/initialize — reserves a reference and an access code the
// popup can resume. Called with the server-controlled amount.
export async function initializeTransaction({ email, amountKobo, reference, metadata }) {
  const body = {
    email: String(email || "").trim(),
    amount: Number(amountKobo) || 0,
    currency: "NGN",
    metadata: metadata || {},
    channels: ["card", "bank", "ussd", "bank_transfer"],
  };
  if (reference) body.reference = String(reference);

  const r = await call("/transaction/initialize", { method: "POST", body });
  if (!r.ok) return r;

  const d = r.data || {};
  return {
    ok: true,
    reference: d.reference,
    accessCode: d.access_code,
    authorizationUrl: d.authorization_url,
    amount: d.amount,
    currency: d.currency,
  };
}

// GET /transaction/verify/:reference — authoritative server-side check.
// `status` is "success", "failed", "abandoned", "reversed", ...
export async function verifyTransaction(reference) {
  const r = await call(`/transaction/verify/${encodeURIComponent(reference)}`);
  if (!r.ok) return r;

  const d = r.data || {};
  return {
    ok: true,
    status: d.status,
    reference: d.reference,
    amount: d.amount,
    currency: d.currency,
    paidAt: d.paid_at,
    channel: d.channel,
    gatewayResponse: d.gateway_response,
  };
}

export default { initializeTransaction, verifyTransaction };
