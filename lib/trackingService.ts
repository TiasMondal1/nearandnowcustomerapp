import { apiFetch, type ApiFetchOptions } from './apiClient';
import { logSilentFailure } from './logSilentFailure';

/**
 * Mobile equivalent of `near-and-now/frontend/src/services/trackingApi.ts`.
 *
 * Uses the public, server-side-only tracking endpoints exposed by the
 * `near-and-now` backend. These endpoints bypass Supabase RLS so the
 * customer can see order status, store coordinates, the assigned delivery
 * partner, and live driver location without us shipping the service-role
 * key into the binary for those fields.
 *
 * Backend mounts these at `/api/tracking/*`
 * (see `near-and-now/backend/src/routes/tracking.routes.ts`).
 */

export interface TrackingOrderItem {
  product_name: string;
  quantity: number;
  unit_price: number;
  image_url?: string;
  unit?: string;
  /** 'unavailable' = no shop had it; it was taken off the order. */
  item_status?: string;
}

export interface TrackingStoreOrder {
  id: string;
  /** Null on the stand-in entry that holds the items while no shop has accepted yet. */
  store_id: string | null;
  status?: string;
  delivery_partner_id?: string;
  order_items?: TrackingOrderItem[];
}

export interface TrackingOrder {
  id: string;
  order_code?: string;
  status: string;
  placed_at?: string;
  created_at?: string;
  delivery_address: string;
  total_amount: number;
  payment_method: string;
  payment_status?: string;
  delivery_latitude?: number;
  delivery_longitude?: number;
  estimated_delivery_time?: string;
  store_orders?: TrackingStoreOrder[];
  /** Items no shop holds: still waiting for one, or dropped as unavailable. Never repeated in `store_orders`. */
  unassigned_items?: TrackingOrderItem[];
  /** 4-digit delivery verification PIN, generated when order is dispatched */
  delivery_otp?: string;
  /**
   * "Who is this order for" (gift orders) — already selected server-side
   * via customer_orders' own `select('*')`, just never typed/rendered on
   * this screen. order/[id].tsx already shows the equivalent fields on the
   * post-purchase detail screen; this was the one tracking-specific gap.
   */
  receiver_name?: string | null;
  receiver_phone?: string | null;
}

export interface TrackingStoreLocation {
  lat: number;
  lng: number;
  label?: string;
  address?: string;
  phone?: string;
  store_id?: string;
}

export interface TrackingDeliveryAgent {
  id: string;
  name: string;
  phone: string;
  vehicle_number?: string;
}

export interface TrackingStatusEvent {
  status: string;
  notes?: string;
  created_at: string;
}

export interface DriverLocation {
  latitude: number;
  longitude: number;
  updated_at: string;
}

/**
 * Per-call transport options forwarded to `apiFetch` (CONTRACTS §2.4). The tracking hook passes
 * `{ timeoutMs: 8000 }` on every poll so a stalled request can never outlive the poll interval
 * (the default 30 s timeout is sized for mutations, not for a 5 s cadence) — 2026-10-03 (mira).
 */
export type TrackingFetchOptions = {
  timeoutMs?: number;
};

function toApiOptions(options?: TrackingFetchOptions): ApiFetchOptions | undefined {
  if (!options || options.timeoutMs === undefined) return undefined;
  return { timeoutMs: options.timeoutMs };
}

export interface TrackingFullResponse {
  order: TrackingOrder;
  statusHistory: TrackingStatusEvent[];
  storeLocations: TrackingStoreLocation[];
  /** Legacy single-agent field — first store's partner. Prefer `deliveryAgents`. */
  deliveryAgent?: TrackingDeliveryAgent;
  /** Map of `delivery_partner_id` → agent details. Use this for multi-store orders. */
  deliveryAgents?: Record<string, TrackingDeliveryAgent>;
}

/**
 * Snapshot of an order + its history + store/agent context.
 *
 * Deliberately does NOT catch-and-return-null here: `apiFetch` already
 * throws well-differentiated messages per status (404 -> "Resource not
 * found.", 5xx -> "Server error...", network failure -> its own message).
 * Swallowing all of that into a uniform `null` meant the caller's "Order
 * not found" fallback fired for every failure mode alike — a transient
 * network blip or a real backend 500 looked identical to the order
 * genuinely not existing. Let real errors propagate so the caller's own
 * catch block can surface the actual reason.
 */
export async function fetchOrderTrackingFull(
  orderId: string,
  options?: TrackingFetchOptions,
): Promise<TrackingFullResponse | null> {
  if (!orderId) return null;
  return apiFetch<TrackingFullResponse>(
    `/api/tracking/orders/${encodeURIComponent(orderId)}/full`,
    toApiOptions(options),
  );
}

/**
 * Map of `delivery_partner_id` → `{ latitude, longitude, updated_at }`.
 * Polled every 2s on the tracking page to drive live driver-marker movement.
 * Returns an empty object on failure so the caller doesn't have to null-guard.
 */
export async function fetchDriverLocations(
  orderId: string,
  options?: TrackingFetchOptions,
): Promise<Record<string, DriverLocation>> {
  if (!orderId) return {};
  try {
    return await apiFetch<Record<string, DriverLocation>>(
      `/api/tracking/orders/${encodeURIComponent(orderId)}/driver-locations`,
      toApiOptions(options),
    );
  } catch (err) {
    logSilentFailure('[TRACKING] fetchDriverLocations', err);
    return {};
  }
}
