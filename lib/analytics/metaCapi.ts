import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { CANONICAL_BASE_URL } from "@/lib/seo";

/**
 * Meta Conversions API — reports a Purchase from the server.
 *
 * The browser pixel loses sales to ad blockers and to customers who close the
 * tab before the success page loads. This sends the same sale from the server.
 * Both copies carry the same event name and event id (purchaseEventId), so
 * Meta counts one sale, not two.
 *
 * Rules this file must keep:
 * - It NEVER throws. The order routes refund the customer when anything throws
 *   after payment capture, so a tracking error must not reach them.
 * - It sends nothing unless the visitor accepted cookies, same as the pixel.
 * - Without META_CAPI_TOKEN and NEXT_PUBLIC_META_PIXEL_ID it does nothing.
 */

const GRAPH_VERSION = "v26.0";
const TIMEOUT_MS = 2500;

/** Must match the eventID that trackPurchase gives the browser pixel. */
export function purchaseEventId(orderId: string) {
  return `purchase_${orderId}`;
}

interface PurchaseOrder {
  orderId: string;
  total: number;
  items: Array<{ productId: string; price: number; quantity: number }>;
  shippingAddress?: {
    fullName?: string; email?: string; phone?: string;
    city?: string; state?: string; pincode?: string;
  };
}

/** SHA-256, as Meta requires for customer details. Empty values are left out. */
function hash(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  return [crypto.createHash("sha256").update(value).digest("hex")];
}

const lower = (v?: string) => (v ?? "").trim().toLowerCase();
const compact = (v?: string) => lower(v).replace(/[^a-z0-9]/g, "");

/** Digits only, with the 91 country code. */
function phoneDigits(v?: string) {
  const digits = (v ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return digits.length === 10 ? `91${digits}` : digits;
}

export async function sendMetaPurchase(
  req: NextRequest,
  order: PurchaseOrder,
  adConsent: unknown,
): Promise<void> {
  try {
    const token = process.env.META_CAPI_TOKEN?.trim();
    const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim();
    if (!token || !pixelId || adConsent !== true) return;

    const a = order.shippingAddress ?? {};
    const names = lower(a.fullName).split(/\s+/).filter(Boolean);
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
      req.headers.get("x-real-ip") || undefined;
    const testCode = process.env.META_TEST_EVENT_CODE?.trim();

    // JSON.stringify drops the undefined fields.
    const body = JSON.stringify({
      data: [{
        event_name: "Purchase",
        event_time: Math.floor(Date.now() / 1000),
        event_id: purchaseEventId(order.orderId),
        action_source: "website",
        event_source_url: `${CANONICAL_BASE_URL}/checkout`,
        user_data: {
          em: hash(lower(a.email)),
          ph: hash(phoneDigits(a.phone)),
          fn: hash(names[0]),
          ln: hash(names.length > 1 ? names[names.length - 1] : undefined),
          ct: hash(compact(a.city)),
          st: hash(compact(a.state)),
          zp: hash(compact(a.pincode)),
          country: hash("in"),
          client_ip_address: ip,
          client_user_agent: req.headers.get("user-agent") || undefined,
          fbp: req.cookies.get("_fbp")?.value,
          fbc: req.cookies.get("_fbc")?.value,
        },
        custom_data: {
          currency: "INR",
          value: order.total,
          order_id: order.orderId,
          content_type: "product",
          content_ids: order.items.map((i) => i.productId),
          contents: order.items.map((i) => ({
            id: i.productId, quantity: i.quantity, item_price: i.price,
          })),
          num_items: order.items.reduce((n, i) => n + i.quantity, 0),
        },
      }],
      ...(testCode ? { test_event_code: testCode } : {}),
    });

    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pixelId}/events`, {
      method: "POST",
      // In a header, not the URL, so the token cannot end up in URL logs.
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null))?.error;
      console.error("[meta-capi] Purchase rejected", {
        orderId: order.orderId, status: res.status, code: err?.code, message: err?.message,
      });
    }
  } catch (err) {
    console.error("[meta-capi] Purchase not sent", {
      orderId: order?.orderId, reason: err instanceof Error ? err.name : "unknown",
    });
  }
}
