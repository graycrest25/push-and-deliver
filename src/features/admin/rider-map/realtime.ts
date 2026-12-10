import { api, ApiError, renewRealtimeSession } from "@/lib/api";
import {
  applyMapFrame,
  type MapFrame,
  type View,
  type Viewport,
} from "./model";

const ticketPath = "/v1/realtime/tickets";
const protocol = "pnd.realtime.v1";
const subscribeInterval = 1050;
const tick = 5000;
type Ticket = {
  ticket: string;
  expiresAt: string;
  socketUrl: string;
  protocol: string;
};
type Failure = {
  code: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
};
type ServerFrame =
  | (MapFrame & { protocol: string; id?: string; subscriptionId: string })
  | {
      protocol: string;
      type: "authenticated";
      id: string;
      data: { expiresAt: string };
    }
  | {
      protocol: string;
      type: "error";
      id?: string;
      subscriptionId?: string;
      error: Failure;
    };
type Connection =
  | {
      status:
        | "connecting"
        | "live"
        | "delayed"
        | "reconnecting"
        | "unavailable";
    }
  | { status: "error" | "forbidden"; message: string };
export type MapFeed = { view: View | null; connection: Connection };
const ticket = (signal: AbortSignal) =>
  api<Ticket>(ticketPath, { method: "POST", body: "{}", signal });

function retryDelay(retryAfter: string | undefined) {
  if (!retryAfter) return 0;
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  return Math.max(0, (Date.parse(retryAfter) || 0) - Date.now());
}

export function connectRiderMap(
  publish: (feed: MapFeed) => void,
  reloadStates: () => void,
) {
  let feed: MapFeed = { view: null, connection: { status: "connecting" } };
  let socket: WebSocket | undefined;
  let request: AbortController | undefined;
  let wanted: Viewport | null = null;
  let active:
    | { id: string; requestId: string; viewport: Viewport; view: View | null }
    | undefined;
  let authId: string | undefined;
  let authenticated = false;
  let stopped = false;
  let terminal = false;
  let sessionRecovery = false;
  let invalidRetried = false;
  let frameTimeouts = 0;
  let retryCount = 0;
  let lastSubscribe = -Infinity;
  let nextSubscribe = 0;
  let serial = 0;
  let subscriptionSerial = 0;
  let reconnectTimer: number | undefined;
  let subscribeTimer: number | undefined;
  let renewalTimer: number | undefined;
  let authTimer: number | undefined;
  let slowTimer: number | undefined;
  let lostTimer: number | undefined;

  const id = (prefix: string) => `rider-map-${prefix}-${++serial}`;
  const backoff = () =>
    Math.min(
      30_000,
      1000 * 2 ** Math.min(retryCount++, 5) * (0.8 + Math.random() * 0.4),
    );
  const setFeed = (connection: Connection, view = feed.view) => {
    feed = { view, connection };
    publish(feed);
  };
  const send = (type: string, data: object, requestId = id(type)) => {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ id: requestId, type, data }));
  };
  const clearWatchdog = () => {
    window.clearTimeout(slowTimer);
    window.clearTimeout(lostTimer);
  };
  const dropView = () => {
    if (active) send("unsubscribe", { subscriptionId: active.id });
    active = undefined;
    clearWatchdog();
  };
  const closeSocket = () => {
    request?.abort();
    request = undefined;
    dropView();
    window.clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    window.clearTimeout(subscribeTimer);
    window.clearTimeout(renewalTimer);
    window.clearTimeout(authTimer);
    authId = undefined;
    authenticated = false;
    const current = socket;
    socket = undefined;
    current?.close();
  };
  const fail = (status: "forbidden" | "error", message: string) => {
    terminal = true;
    closeSocket();
    setFeed({ status, message }, null);
  };
  function reconnect(delay = 0) {
    closeSocket();
    if (stopped || terminal) return;
    setFeed({ status: "reconnecting" }, null);
    reconnectTimer = window.setTimeout(
      () => {
        reconnectTimer = undefined;
        void open();
      },
      Math.max(delay, backoff()),
    );
  }
  function watchFrames() {
    clearWatchdog();
    slowTimer = window.setTimeout(
      () => setFeed({ status: "delayed" }),
      tick * 2,
    );
    lostTimer = window.setTimeout(() => {
      if (frameTimeouts++ === 0) recoverView(0, { status: "delayed" });
      else reconnect();
    }, tick * 3);
  }
  function subscribe() {
    window.clearTimeout(subscribeTimer);
    if (!authenticated || !wanted || wanted.key === active?.viewport.key)
      return;
    const now = performance.now();
    const wait =
      Math.max(lastSubscribe + subscribeInterval, nextSubscribe) - now;
    if (wait > 0) {
      subscribeTimer = window.setTimeout(subscribe, Math.ceil(wait));
      return;
    }
    dropView();
    const subscriptionId = `map-view-${++subscriptionSerial}`;
    const requestId = id("map-request");
    active = { id: subscriptionId, requestId, viewport: wanted, view: null };
    const { stateId, zoom, bounds } = wanted;
    lastSubscribe = now;
    send(
      "subscribe",
      { subscriptionId, topic: "rider_map", stateId, zoom, bounds },
      requestId,
    );
    watchFrames();
  }
  function recoverView(delay: number, connection: Connection) {
    dropView();
    nextSubscribe = performance.now() + delay;
    setFeed(connection);
    subscribe();
  }
  function authenticate(
    type: "authenticate" | "reauthenticate",
    value: Ticket,
  ) {
    authId = id("auth");
    send(type, { ticket: value.ticket }, authId);
    window.clearTimeout(authTimer);
    authTimer = window.setTimeout(() => reconnect(), 6000);
  }
  function handleTicketError(error: unknown) {
    if (error instanceof ApiError) {
      if (error.status === 401 || error.status === 403) {
        fail("forbidden", error.message);
        return;
      }
      if (
        error.code === "configuration" ||
        error.status === 400 ||
        error.status === 404
      ) {
        fail("error", error.message);
        return;
      }
      reconnect(retryDelay(error.retryAfter));
      return;
    }
    reconnect();
  }
  async function renew(current: WebSocket) {
    const controller = new AbortController();
    request = controller;
    try {
      await renewRealtimeSession();
      if (socket !== current || controller.signal.aborted) return;
      const value = await ticket(controller.signal);
      if (socket === current) authenticate("reauthenticate", value);
    } catch (error) {
      if (socket === current && !controller.signal.aborted)
        handleTicketError(error);
    }
  }
  function onFrame(current: WebSocket, raw: string) {
    let frame: ServerFrame;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (frame?.protocol !== protocol) return;

    if (frame.type === "authenticated" && authId && frame.id === authId) {
      const expires = Date.parse(frame.data?.expiresAt);
      if (!Number.isFinite(expires) || expires <= Date.now()) {
        reconnect();
        return;
      }
      window.clearTimeout(authTimer);
      authId = undefined;
      authenticated = true;
      const lifetime = expires - Date.now();
      renewalTimer = window.setTimeout(
        () => void renew(current),
        lifetime - Math.min(60_000, lifetime / 2),
      );
      subscribe();
      return;
    }
    if (frame.type === "error") {
      if (frame.id && frame.id === authId) {
        if (frame.error?.code === "forbidden")
          fail(
            "forbidden",
            "Your account no longer has access to the live rider map.",
          );
        else {
          sessionRecovery = frame.error?.code === "invalid_credentials";
          reconnect(retryDelay(String(frame.error?.retryAfterSeconds ?? "")));
        }
        return;
      }
      if (
        !active ||
        (frame.id !== active.requestId && frame.subscriptionId !== active.id)
      )
        return;
      switch (frame.error?.code) {
        case "forbidden":
          fail(
            "forbidden",
            "Your account no longer has access to the live rider map.",
          );
          return;
        case "not_found":
          fail("error", "This state is unavailable.");
          reloadStates();
          return;
        case "invalid_credentials":
          sessionRecovery = true;
          reconnect();
          return;
        case "rate_limited":
          recoverView(
            Math.max(1000, (frame.error.retryAfterSeconds ?? 1) * 1000),
            { status: "unavailable" },
          );
          return;
        case "snapshot_required":
        case "capacity_reached":
          recoverView(backoff(), { status: "delayed" });
          return;
        case "unavailable":
          recoverView(backoff(), { status: "unavailable" });
          return;
        case "invalid_request":
          if (!invalidRetried) {
            invalidRetried = true;
            recoverView(1200, { status: "unavailable" });
            return;
          }
          break;
        default:
          if (frame.error?.retryable) {
            recoverView(backoff(), { status: "unavailable" });
            return;
          }
      }
      fail("error", "Rider data could not load for this view.");
      return;
    }
    if (frame.type !== "snapshot" && frame.type !== "update") return;
    if (
      !active ||
      frame.subscriptionId !== active.id ||
      !Number.isSafeInteger(frame.data?.revision)
    )
      return;
    if (active.view && frame.data.revision <= active.view.revision) return;
    const view = applyMapFrame(active.view, frame, active.viewport);
    if (!view) {
      recoverView(0, { status: "delayed" });
      return;
    }
    active.view = view;
    retryCount = 0;
    frameTimeouts = 0;
    invalidRetried = false;
    setFeed({ status: "live" }, view);
    watchFrames();
  }
  async function open() {
    if (stopped || terminal || !wanted) return;
    const controller = new AbortController();
    request = controller;
    try {
      if (sessionRecovery) await renewRealtimeSession();
      if (controller.signal.aborted) return;
      sessionRecovery = false;
      const value = await ticket(controller.signal);
      if (controller.signal.aborted) return;
      if (Date.parse(value.expiresAt) <= Date.now()) {
        reconnect();
        return;
      }
      const current = new WebSocket(value.socketUrl, value.protocol);
      socket = current;
      authTimer = window.setTimeout(() => reconnect(), 10_000);
      current.onopen = () => {
        if (socket === current) authenticate("authenticate", value);
      };
      current.onmessage = (event) => {
        if (socket === current && typeof event.data === "string")
          onFrame(current, event.data);
      };
      current.onclose = () => {
        if (socket === current) reconnect();
      };
    } catch (error) {
      if (!controller.signal.aborted) handleTicketError(error);
    }
  }
  return {
    setViewport(viewport: Viewport) {
      if (viewport.key !== wanted?.key) invalidRetried = false;
      wanted = viewport;
      if (!request && reconnectTimer === undefined) void open();
      else subscribe();
    },
    clearViewport() {
      wanted = null;
      window.clearTimeout(subscribeTimer);
      dropView();
      if (!terminal) setFeed({ status: "connecting" }, null);
    },
    close() {
      stopped = true;
      closeSocket();
    },
  };
}
