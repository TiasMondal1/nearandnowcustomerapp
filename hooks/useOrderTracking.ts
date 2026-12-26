// codename: mira
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { TERMINAL_STATUSES } from '../constants/orderStatus';
import { OFFLINE_MESSAGE } from '../lib/apiClient';
import { buildSyntheticTracking } from '../lib/dev/syntheticTracking';
import { getDevFlag, subscribeDevFlags, useDevFlag } from '../lib/devFlags';
import { feedback } from '../lib/feedback';
import { getIsOnline } from '../lib/network';
import { getOrderPaymentStatus } from '../lib/orderService';
import {
  type DriverLocation,
  type TrackingFullResponse,
  fetchDriverLocations,
  fetchOrderTrackingFull,
} from '../lib/trackingService';
import { useIsOnline } from './useIsOnline';
import { useRefetchOnReconnect } from './useRefetchOnReconnect';

/** Status poll while the rider is moving (`order_picked_up` / `in_transit`). */
const FAST_POLL_MS = 5_000;
/** Status poll while the order waits on the store (pending / preparing / collecting). */
const SLOW_POLL_MS = 10_000;
/**
 * Driver-location poll, only while a rider is assigned. The rider app sends a fix every 10–15 s while
 * moving, so 5 s keeps the marker within one fix of live without 30 requests a minute.
 */
const DRIVER_POLL_MS = 5_000;
/** Every tracking request: a stalled call must never outlive the poll cadence (CONTRACTS §2.4). */
const REQUEST_TIMEOUT_MS = 8_000;
/**
 * A timed poll reads only the order's status and payment status (`?fields=status`, one row) and fetches the full
 * snapshot (store orders, items, history) only when either changed, or when the last full one is older than this,
 * which keeps the ETA and item changes current. Every poll used to fetch the full snapshot (O7,
 * near-and-now docs/bug-register-2026-12.md). First load, resume, refocus and reconnect still fetch it in full.
 */
const FULL_REFRESH_MAX_MS = 30_000;
const FAST_POLL_STATUSES: readonly string[] = ['order_picked_up', 'in_transit'];

export interface UseOrderTrackingResult {
  data: TrackingFullResponse | null;
  /** `delivery_partner_id` → live coords. Empty until the rider has been assigned. */
  driverLocations: Record<string, DriverLocation>;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** `Date.now()` of the last SUCCESSFUL poll — changes on every poll even when the snapshot did not (LivePill pulses once per update). */
  lastUpdatedAt: number | null;
  /**
   * True while no requests are made because the app is in the background / inactive, or offline (unless
   * `Dev_Cobalt_inhibit_Feature`). Drives the "Signal lost" UI. The polls ALSO sleep while the tracking route is
   * not focused (a pushed support / rate screen), but that is not surfaced here — it is not a lost signal.
   */
  paused: boolean;
}

export function isTerminalStatus(status: string | null | undefined): boolean {
  return !!status && TERMINAL_STATUSES.some((s) => s === status);
}

/**
 * The parts of a snapshot the screen renders from. `refresh()` only calls `setData` when this key changes
 * (design/speed-and-ease #8, MAP P7): a poll that brings nothing new must not re-render the map subtree.
 * `delivery_otp` is included on top of the #8 formula so a PIN that lands without a status change still paints;
 * so is each store's item count, so lines that arrive (or change) without a status change paint too.
 */
export function snapshotKey(next: TrackingFullResponse): string {
  const order = next.order;
  const stores = (order?.store_orders ?? [])
    .map((so) => `${so.id}:${so.status ?? ''}:${so.delivery_partner_id ?? ''}:${so.order_items?.length ?? 0}`)
    .join('|');
  // Items no shop holds: one dropped as unavailable changes neither the order's status nor any store.
  const unassigned = (order?.unassigned_items ?? []).map((it) => it.item_status ?? '').join('|');
  return [
    order?.status ?? '',
    order?.payment_status ?? '',
    order?.estimated_delivery_time ?? '',
    stores,
    unassigned,
    next.statusHistory?.length ?? 0,
    order?.delivery_otp ?? '',
  ].join('#');
}

/** Same coordinate + timestamp for every id → the previous object is kept (no re-render of the markers). */
function mergeDriverLocations(
  prev: Record<string, DriverLocation>,
  next: Record<string, DriverLocation>,
): Record<string, DriverLocation> {
  let changed = false;
  let merged: Record<string, DriverLocation> | null = null;
  for (const id of Object.keys(next)) {
    const a = prev[id];
    const b = next[id];
    // An answer older than what is on screen (a slow request overtaken by a later one, or by the realtime
    // channel) is dropped: the rider marker must never jump back along the route.
    if (a && Date.parse(b.updated_at) < Date.parse(a.updated_at)) continue;
    if (!a || a.latitude !== b.latitude || a.longitude !== b.longitude || a.updated_at !== b.updated_at) {
      changed = true;
      (merged ??= { ...prev })[id] = b;
    }
  }
  return changed && merged ? merged : prev;
}

function isAppActive(state: AppStateStatus | null | undefined): boolean {
  // 'unknown' (first read on some Android builds) counts as active — we only pause on explicit background/inactive.
  return state !== 'background' && state !== 'inactive';
}

/**
 * Live tracking data for one order (React Native port of the web app's `useOrderTrackingRealtime`, rebuilt 2026-10-03
 * for poll hygiene — design/speed-and-ease #8, MAP §4.2 P7, §7.17):
 *
 *   1. Status poll every 5 s while the rider is moving and 10 s otherwise (`Dev_Tracking_inhibit_PollMs` overrides):
 *      each tick reads `?fields=status` and fetches the full snapshot `/api/tracking/orders/:id/full` only when the
 *      status or payment status changed or the last one is 30 s old (FULL_REFRESH_MAX_MS, O7). The poll is
 *      STOPPED once the status is terminal, cleared while the app is in the
 *      background or the route is not focused (a pushed support / rate screen) and restarted (after one immediate
 *      refresh) on resume / refocus, and paused — no requests at all — while offline (`useRefetchOnReconnect` fires
 *      one refresh when the network comes back).
 *   2. No realtime channels. This app has no Supabase sign-in, so RLS lets no order row reach it over realtime. The
 *      last one, `order_status_history` INSERTs, relied on a policy that let anyone read every order's history; that
 *      policy is dropped (B9, near-and-now docs/bug-register-2026-12.md) and the poll above carries every change.
 *   3. Driver location: a 5 s poll of `/api/tracking/orders/:id/driver-locations`, run ONLY while a rider is assigned
 *      (`driverIds.length > 0`) and stopped under the same background / offline / unfocused gates. No realtime
 *      channel: `driver_locations` is service-role-only, so an anon-key channel never delivers (B2).
 *
 * `setData` runs only when `snapshotKey` changes; `lastUpdatedAt` changes on every successful poll.
 * Synthetic seam: while `Dev_Tracking_inhibit_SyntheticStatus !== 'off'`, `refresh()` resolves
 * `buildSyntheticTracking()` with no network, and a flag change re-runs it.
 * Passive feedback (motion doc M23): a status that CHANGES while the screen is focused → `feedback.passive('tap')`,
 * `order_delivered` → `feedback.passive('success')`; the first observed status never fires.
 */
export function useOrderTracking(orderId: string | undefined): UseOrderTrackingResult {
  const [data, setData] = useState<TrackingFullResponse | null>(null);
  const [driverLocations, setDriverLocations] = useState<Record<string, DriverLocation>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  // State twin of AppState for render/effects (the listener below keeps it current).
  const [appActive, setAppActive] = useState(() => isAppActive(AppState.currentState));

  const online = useIsOnline();
  const cobaltInhibited = useDevFlag('Dev_Cobalt_inhibit_Feature');
  const pollMsOverride = useDevFlag('Dev_Tracking_inhibit_PollMs');
  const syntheticStatus = useDevFlag('Dev_Tracking_inhibit_SyntheticStatus');
  const synthetic = syntheticStatus !== 'off';

  // Latest in-flight sequence so a slow poll never writes a stale snapshot over a fresher one.
  const seqRef = useRef(0);
  const lastKeyRef = useRef<string | null>(null);
  const lastStatusRef = useRef<string | null>(null);
  const hasDataRef = useRef(false);
  // When the last full snapshot landed, and its payment status: the light poll compares against them (O7).
  const lastFullAtRef = useRef(0);
  const lastPaymentStatusRef = useRef<string | null>(null);
  // Screen focus (M23): passive feedback only while the tracking screen is the visible route.
  const focusedRef = useRef(false);
  // State twin of focus for the poll effects: no status / driver polls under a pushed support / rate screen.
  const [focused, setFocused] = useState(false);
  // Set on the first blur so a refocus (back from a pushed screen) triggers one immediate refresh, never the first focus.
  const blurredOnceRef = useRef(false);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  // When the synthetic mode was entered — the fake ETA counts down from here.
  const syntheticStartedAtRef = useRef(Date.now());

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      setFocused(true);
      // Back from a pushed screen: one immediate refresh, then the poll effect below re-arms (same shape as AppState resume).
      if (blurredOnceRef.current && !isTerminalStatus(lastStatusRef.current)) refreshRef.current();
      return () => {
        focusedRef.current = false;
        blurredOnceRef.current = true;
        setFocused(false);
      };
    }, []),
  );

  const status = data?.order?.status ?? null;
  const terminal = isTerminalStatus(status);
  const offlinePaused = !online && !cobaltInhibited;
  const paused = !appActive || offlinePaused;
  // Poll gate: `paused` (surfaced as "Signal lost") plus route focus (not surfaced — a covered screen has not lost signal).
  const pollsAsleep = paused || !focused;
  const pollMs =
    pollMsOverride > 0 ? pollMsOverride : status && FAST_POLL_STATUSES.includes(status) ? FAST_POLL_MS : SLOW_POLL_MS;

  /** Diff + commit one snapshot; fires the passive feedback for an observed status change. */
  const applySnapshot = useCallback((next: TrackingFullResponse) => {
    const key = snapshotKey(next);
    if (key !== lastKeyRef.current) {
      lastKeyRef.current = key;
      setData(next);
    }
    hasDataRef.current = true;
    lastFullAtRef.current = Date.now();
    lastPaymentStatusRef.current = String(next.order?.payment_status || 'pending');
    setLastUpdatedAt(Date.now());

    const nextStatus = next.order?.status ?? null;
    const prevStatus = lastStatusRef.current;
    if (prevStatus !== null && nextStatus !== null && prevStatus !== nextStatus && focusedRef.current) {
      // `feedback` itself drops the call when AppState is not active and debounces passive events by 3 s.
      feedback.passive(nextStatus === 'order_delivered' ? 'success' : 'tap');
    }
    lastStatusRef.current = nextStatus;
  }, []);

  const refresh = useCallback(async () => {
    if (!orderId) return;

    // ── Synthetic seam: no network, resolves locally ──
    const syntheticNow = getDevFlag('Dev_Tracking_inhibit_SyntheticStatus');
    if (syntheticNow !== 'off') {
      seqRef.current += 1; // any real response still in flight is now stale
      const built = buildSyntheticTracking(orderId, syntheticNow, syntheticStartedAtRef.current);
      applySnapshot(built.snapshot);
      setDriverLocations((prev) => mergeDriverLocations(prev, built.driverLocations));
      setError(null);
      setLoading(false);
      return;
    }

    // ── Offline pause: no requests (cobalt). With nothing painted yet, surface the offline error instead of a skeleton. ──
    if (!getIsOnline() && !getDevFlag('Dev_Cobalt_inhibit_Feature')) {
      if (!hasDataRef.current) {
        setError(OFFLINE_MESSAGE);
        setLoading(false);
      }
      return;
    }

    const mySeq = ++seqRef.current;
    try {
      const next = await fetchOrderTrackingFull(orderId, { timeoutMs: REQUEST_TIMEOUT_MS });
      if (mySeq !== seqRef.current) return; // newer fetch already won
      if (next) {
        applySnapshot(next);
        setError(null);
      } else {
        setError('Order not found');
      }
    } catch (err) {
      if (mySeq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load tracking');
    } finally {
      if (mySeq === seqRef.current) setLoading(false);
    }
  }, [orderId, applySnapshot]);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  // ── Initial load + when orderId changes ──
  useEffect(() => {
    if (!orderId) {
      setLoading(false);
      return;
    }
    lastKeyRef.current = null;
    lastStatusRef.current = null;
    hasDataRef.current = false;
    setLoading(true);
    refresh();
  }, [orderId, refresh]);

  // ── AppState: background/inactive clears the intervals (via `appActive`); active → one immediate refresh, then restart ──
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const active = isAppActive(next);
      setAppActive(active);
      if (active && !isTerminalStatus(lastStatusRef.current)) refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  // One timed poll (O7): the light status read, and the full snapshot only when something moved or it is due.
  const pollTick = useCallback(async () => {
    if (!orderId) return;
    const fullDue = Date.now() - lastFullAtRef.current >= FULL_REFRESH_MAX_MS;
    if (!hasDataRef.current || fullDue || getDevFlag('Dev_Tracking_inhibit_SyntheticStatus') !== 'off') {
      await refresh();
      return;
    }
    if (!getIsOnline() && !getDevFlag('Dev_Cobalt_inhibit_Feature')) return;
    const light = await getOrderPaymentStatus(orderId, { timeoutMs: REQUEST_TIMEOUT_MS });
    // A failed light read goes to the full fetch, which owns the error state.
    if (!light || light.status !== (lastStatusRef.current ?? '') || light.payment_status !== lastPaymentStatusRef.current) {
      await refresh();
      return;
    }
    setLastUpdatedAt(Date.now());
  }, [orderId, refresh]);

  // ── Adaptive status poll: stopped on terminal, cleared in background / under a pushed screen, paused offline ──
  useEffect(() => {
    if (!orderId || terminal || pollsAsleep) return;
    let polling = false;
    const id = setInterval(() => {
      if (polling) return; // one poll at a time: a slow full fetch must not stack behind the next tick
      polling = true;
      void pollTick().finally(() => {
        polling = false;
      });
    }, pollMs);
    return () => clearInterval(id);
  }, [orderId, terminal, pollsAsleep, pollMs, pollTick]);

  // ── Reconnect: one refresh when the network comes back (no-op under Dev_Cobalt_inhibit_ReconnectRefetch / _Feature) ──
  useRefetchOnReconnect(refresh, !!orderId && !terminal);

  // ── Synthetic flag changes re-run refresh (entering synthetic restarts the fake clock; leaving it refetches real data) ──
  useEffect(() => {
    if (!orderId) return;
    let last = getDevFlag('Dev_Tracking_inhibit_SyntheticStatus');
    if (last !== 'off') syntheticStartedAtRef.current = Date.now();
    return subscribeDevFlags(() => {
      const next = getDevFlag('Dev_Tracking_inhibit_SyntheticStatus');
      if (next === last) return;
      const modeChanged = next === 'off' || last === 'off';
      last = next;
      if (modeChanged) {
        // Crossing real ↔ synthetic is a new data source: the first status seen there must not read as an "advance".
        lastStatusRef.current = null;
        lastKeyRef.current = null;
        if (next !== 'off') syntheticStartedAtRef.current = Date.now();
      }
      refresh();
    });
  }, [orderId, refresh]);

  // Driver ids currently assigned to this order — a stable joined string (not `data` itself) as the effect
  // dependency below, so the location poll only restarts when the set of assigned drivers changes
  // (e.g. reassignment), not on every order refetch.
  const driverIds = useMemo(() => {
    const ids = (data?.order?.store_orders || [])
      .map((so) => so.delivery_partner_id)
      .filter((id): id is string => !!id);
    return [...new Set(ids)];
  }, [data?.order?.store_orders]);
  const driverIdsKey = driverIds.join(',');

  // A reassignment (different id set) drops the old rider's coordinate; the synthetic seam writes its own.
  useEffect(() => {
    if (synthetic) return;
    setDriverLocations({});
  }, [driverIdsKey, synthetic]);

  // ── Driver location: a poll, ONLY with a rider, never on terminal / background / offline / unfocused ──
  // There is no realtime channel here. `driver_locations` is readable only by the service role, so a
  // postgres_changes channel opened with this app's anon key reports SUBSCRIBED but never delivers a row.
  // The old code trusted SUBSCRIBED and stopped polling, so the rider marker froze after the first fetch
  // (B2, near-and-now docs/bug-register-2026-12.md). The backend endpoint checks the order belongs to the customer.
  useEffect(() => {
    if (!orderId || terminal || synthetic || pollsAsleep || driverIdsKey === '') return;

    let cancelled = false;
    // One request at a time: a request may take up to 8 s, longer than the tick.
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      let next: Record<string, DriverLocation>;
      try {
        next = await fetchDriverLocations(orderId, { timeoutMs: REQUEST_TIMEOUT_MS });
      } finally {
        polling = false;
      }
      if (cancelled) return;
      if (Object.keys(next).length > 0) {
        setDriverLocations((prev) => mergeDriverLocations(prev, next));
      }
    };

    poll();
    const pollTimer = setInterval(poll, DRIVER_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(pollTimer);
    };
  }, [orderId, driverIdsKey, terminal, synthetic, pollsAsleep]);

  return { data, driverLocations, loading, error, refresh, lastUpdatedAt, paused };
}
