import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconMapPin,
  IconMotorbike,
} from "@tabler/icons-react";
import { Label } from "@/components/ui/label";
import { RefreshButton } from "@/components/ui/refresh-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/contexts/UserContext";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Heading } from "../shared";
import { MapSurface } from "./map-surface";
import {
  contains,
  countRiders,
  statePath,
  statusLabels,
  type Cluster,
  type OfficeState,
  type Rider,
  type RiderStatus,
  type Viewport,
} from "./model";
import { connectRiderMap, type MapFeed } from "./realtime";
import { RiderDetails } from "./rider-details";
import "./rider-map.css";

const initialFeed: MapFeed = {
  view: null,
  connection: { status: "connecting" },
};
const statuses: RiderStatus[] = ["online", "stale_gps", "offline"];
const noRiders: Rider[] = [];
const noClusters: Cluster[] = [];
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const relative = new Intl.RelativeTimeFormat("en-NG", {
  numeric: "always",
  style: "short",
});

function fixAge(observedAt: string, now: number) {
  const minutes = Math.max(
    0,
    Math.floor((now - Date.parse(observedAt)) / 60_000),
  );
  if (!minutes) return "Just now";
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour");
  return relative.format(-Math.floor(minutes / 1440), "day");
}

export function LiveRiderMap() {
  const { user } = useCurrentUser();
  const preference = `pnd-rider-map-state:${user?.id}`;
  const [states, setStates] = useState<OfficeState[] | null>(null);
  const [statesError, setStatesError] = useState("");
  const [stateId, setStateId] = useState("");
  const [catalogueAttempt, setCatalogueAttempt] = useState(0);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [feed, setFeed] = useState(initialFeed);
  const [mapError, setMapError] = useState("");
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [visible, setVisible] = useState(!document.hidden);
  const [filter, setFilter] = useState<RiderStatus | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [listExpanded, setListExpanded] = useState(false);
  const [now, setNow] = useState(Date.now);
  const connection = useRef<ReturnType<typeof connectRiderMap>>();
  const currentViewport = useRef<Viewport | null>(null);
  const selectionTrigger = useRef<HTMLButtonElement | null>(null);
  const reloadedStates = useRef(false);
  const office = states?.find((state) => state.stateId === stateId);
  const canConnect = !!office && !mapError && visible;

  useEffect(() => {
    const controller = new AbortController();
    setStates(null);
    setStatesError("");
    void api<OfficeState[]>(statePath, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        let last = "";
        try {
          last = localStorage.getItem(preference) ?? "";
        } catch {
          /* Storage is optional. */
        }
        setStates(result);
        setStateId(
          result.find((state) => state.stateId === last)?.stateId ??
            result[0]?.stateId ??
            "",
        );
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setStatesError(error.message);
      });
    return () => controller.abort();
  }, [preference, catalogueAttempt]);

  useEffect(() => {
    const updateVisibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", updateVisibility);
    return () =>
      document.removeEventListener("visibilitychange", updateVisibility);
  }, []);

  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [visible]);

  useEffect(() => {
    setFeed(initialFeed);
    if (!canConnect) return;
    const client = connectRiderMap(
      (next) => {
        if (next.connection.status === "live") reloadedStates.current = false;
        setFeed(next);
      },
      () => {
        if (reloadedStates.current) return;
        reloadedStates.current = true;
        currentViewport.current = null;
        setViewport(null);
        setSelected(null);
        setStates(null);
        setCatalogueAttempt((attempt) => attempt + 1);
      },
    );
    connection.current = client;
    if (currentViewport.current) client.setViewport(currentViewport.current);
    return () => {
      connection.current = undefined;
      client.close();
    };
  }, [canConnect, connectionAttempt]);

  const onViewport = useCallback((next: Viewport, settled: boolean) => {
    currentViewport.current = next;
    setViewport((current) => (current?.key === next.key ? current : next));
    if (settled) connection.current?.setViewport(next);
  }, []);

  function selectState(next: string) {
    if (next === stateId) return;
    currentViewport.current = null;
    connection.current?.clearViewport();
    setViewport(null);
    setSelected(null);
    setStateId(next);
    if (feed.connection.status === "error")
      setConnectionAttempt((attempt) => attempt + 1);
    try {
      localStorage.setItem(preference, next);
    } catch {
      /* Storage is optional. */
    }
  }
  const selectRider = useCallback(
    (riderId: string, trigger: HTMLButtonElement) => {
      selectionTrigger.current = trigger;
      setSelected(riderId);
    },
    [],
  );

  const view =
    feed.view?.viewport.stateId === stateId && !mapError && visible
      ? feed.view
      : null;
  const confirmed = !!view && view.viewport.key === viewport?.key;
  const counts = confirmed ? view.counts : null;
  const riders = useMemo(
    () =>
      view?.mode === "riders" && viewport
        ? view.riders.filter(
            (rider) =>
              (!filter || rider.status === filter) &&
              (confirmed || contains(viewport.bounds, rider)),
          )
        : noRiders,
    [view, filter, viewport, confirmed],
  );
  const clusters = useMemo(
    () =>
      confirmed && view.mode === "clusters"
        ? view.clusters.filter(
            (cluster) => countRiders(cluster.counts, filter) > 0,
          )
        : noClusters,
    [confirmed, view, filter],
  );
  const selectedRider = riders.find((rider) => rider.riderId === selected);
  useEffect(() => {
    if (selected && !selectedRider) setSelected(null);
  }, [selected, selectedRider]);

  const status = feed.connection.status;
  const message = "message" in feed.connection ? feed.connection.message : "";
  const connectionText = {
    connecting: "Connecting",
    live: "Live",
    delayed: "Live updates delayed",
    reconnecting: "Reconnecting",
    unavailable: "Rider data temporarily unavailable",
    forbidden: "Access denied",
    error: "Live feed unavailable",
  }[status];
  const pending = !confirmed && !message && !mapError;
  const listMessage = !confirmed
    ? ""
    : counts && countRiders(counts) === 0
      ? "No riders in this view."
      : counts && filter && countRiders(counts, filter) === 0
        ? "No riders match this status in this view."
        : view.mode === "clusters"
          ? "Zoom in to see individual riders."
          : "";

  return (
    <div className="rider-map space-y-5">
      <Heading
        title="Live rider map"
        description="Track motorbike riders across states with active PNF offices."
      />
      {statesError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
          <p role="alert" className="text-sm text-destructive">
            {statesError}
          </p>
          <RefreshButton
            onClick={() => setCatalogueAttempt((attempt) => attempt + 1)}
          >
            Retry states
          </RefreshButton>
        </div>
      )}
      {!states && !statesError && (
        <div aria-label="Loading office states" role="status">
          <Skeleton className="h-9 w-52" />
        </div>
      )}
      {states && !states.length && (
        <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">
          No active PNF office locations are available.
        </p>
      )}
      {!states && (
        <div className="rider-map-frame grid place-items-center rounded-xl border bg-muted">
          {!statesError && (
            <p className="text-sm text-muted-foreground">
              Loading office locations…
            </p>
          )}
        </div>
      )}
      {office && (
        <div className="space-y-4">
          <div className="flex min-w-0 items-center gap-3">
            <Label htmlFor="rider-map-state">State</Label>
            <Select value={stateId} onValueChange={selectState}>
              <SelectTrigger
                id="rider-map-state"
                className="w-52 min-w-0 bg-card"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {states?.map((state) => (
                  <SelectItem key={state.stateId} value={state.stateId}>
                    {state.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="overflow-hidden rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 border-b px-4 py-3 sm:px-5">
              <div
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 sm:w-auto"
                aria-label="Filter riders by status"
                role="group"
              >
                <span className="text-xs font-semibold text-muted-foreground">
                  In this view
                </span>
                <div className="flex max-w-full flex-wrap gap-1.5">
                  {statuses.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={filter === value}
                      onClick={() => setFilter(filter === value ? null : value)}
                      data-status={value}
                      className="rider-map-filter"
                    >
                      <span className="rider-map-dot" aria-hidden="true" />
                      <span>{statusLabels[value]}</span>
                      <span className="tabular-nums font-semibold">
                        {counts
                          ? countRiders(counts, value).toLocaleString()
                          : "—"}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              {!mapError && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span
                    className="flex items-center gap-1.5 font-medium"
                    role="status"
                  >
                    <span
                      className="rider-map-dot"
                      data-status={
                        status === "live"
                          ? "online"
                          : status === "delayed"
                            ? "stale_gps"
                            : "offline"
                      }
                      aria-hidden="true"
                    />
                    {connectionText}
                  </span>
                  {view && (
                    <time className="tabular-nums" dateTime={view.generatedAt}>
                      Updated {clock.format(new Date(view.generatedAt))} WAT
                    </time>
                  )}
                </div>
              )}
            </div>
            <div className="grid min-w-0 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)]">
              <div className="rider-map-frame flex min-w-0">
                {mapError ? (
                  <div className="grid flex-1 place-content-center gap-3 bg-muted px-5 text-center">
                    <IconMapPin
                      className="mx-auto text-muted-foreground"
                      size={26}
                      stroke={1.5}
                      aria-hidden="true"
                    />
                    <p role="alert" className="text-sm font-medium">
                      {mapError}
                    </p>
                    <RefreshButton
                      className="mx-auto"
                      onClick={() => window.location.reload()}
                    >
                      Reload map
                    </RefreshButton>
                  </div>
                ) : (
                  <MapSurface
                    office={office}
                    riders={riders}
                    clusters={clusters}
                    filter={filter}
                    selected={selected}
                    selectRider={selectRider}
                    onViewport={onViewport}
                    onError={setMapError}
                  />
                )}
              </div>
              <aside
                aria-label="Riders in this view"
                className="rider-map-list flex min-w-0 flex-col border-t lg:border-t-0 lg:border-l"
              >
                <div className="hidden items-center gap-2 border-b px-4 py-4 lg:flex">
                  <IconMotorbike
                    size={18}
                    stroke={1.7}
                    className="text-muted-foreground"
                    aria-hidden="true"
                  />
                  <h2 className="font-semibold">Riders in this view</h2>
                </div>
                <button
                  type="button"
                  aria-expanded={listExpanded}
                  aria-controls="rider-map-list"
                  onClick={() => setListExpanded(!listExpanded)}
                  className="flex w-full items-center gap-2 px-4 py-3 text-left font-semibold lg:hidden"
                >
                  <IconMotorbike
                    size={18}
                    stroke={1.7}
                    className="text-muted-foreground"
                    aria-hidden="true"
                  />
                  Riders in this view
                  <IconChevronDown
                    size={16}
                    className={cn(
                      "ml-auto text-muted-foreground",
                      listExpanded && "rotate-180",
                    )}
                    aria-hidden="true"
                  />
                </button>
                <div
                  id="rider-map-list"
                  className={cn(
                    "min-h-0 flex-1 flex-col border-t lg:flex lg:border-t-0",
                    listExpanded ? "flex" : "hidden",
                  )}
                >
                  {pending && (
                    <p
                      className="border-b px-4 py-2.5 text-xs text-muted-foreground"
                      role="status"
                    >
                      {view
                        ? "Updating this view…"
                        : "Loading riders in this view…"}
                    </p>
                  )}
                  <div
                    className={cn(
                      "min-h-0 flex-1 overflow-y-auto",
                      status === "delayed" && "opacity-75",
                    )}
                  >
                    {message && (
                      <div className="space-y-3 p-4 text-sm">
                        <p role="alert" className="text-destructive">
                          {message}
                        </p>
                        {status !== "forbidden" && (
                          <RefreshButton
                            onClick={() => {
                              reloadedStates.current = false;
                              setConnectionAttempt((attempt) => attempt + 1);
                            }}
                          >
                            Retry live feed
                          </RefreshButton>
                        )}
                      </div>
                    )}
                    {listMessage && (
                      <p className="px-4 py-5 text-sm text-muted-foreground">
                        {listMessage}
                      </p>
                    )}
                    {pending && !view && (
                      <div className="space-y-4 p-4" aria-hidden="true">
                        {[0, 1, 2].map((item) => (
                          <Skeleton key={item} className="h-10 w-full" />
                        ))}
                      </div>
                    )}
                    {riders.length > 0 && (
                      <ul className="divide-y">
                        {riders.map((rider) => (
                          <RiderRow
                            key={rider.riderId}
                            rider={rider}
                            selected={rider.riderId === selected}
                            now={now}
                            onSelect={selectRider}
                          />
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </aside>
            </div>
          </div>
        </div>
      )}
      <RiderDetails
        rider={selectedRider}
        onClose={() => setSelected(null)}
        restoreFocus={() => {
          const trigger = selectionTrigger.current;
          const fallback = document.getElementById("rider-map-state");
          (trigger?.isConnected ? trigger : fallback)?.focus({
            preventScroll: true,
          });
        }}
      />
    </div>
  );
}

const RiderRow = memo(function RiderRow({
  rider,
  selected,
  now,
  onSelect,
}: {
  rider: Rider;
  selected: boolean;
  now: number;
  onSelect: (id: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={selected}
        onClick={(event) => onSelect(rider.riderId, event.currentTarget)}
        className="group flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-expanded:bg-accent"
      >
        <span className="rider-map-row-icon" data-status={rider.status}>
          <IconMotorbike size={19} stroke={1.7} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {rider.displayName}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{statusLabels[rider.status]}</span>
            <time
              className="inline-flex items-center gap-1"
              dateTime={rider.observedAt}
            >
              <IconClock size={13} aria-hidden="true" />
              {fixAge(rider.observedAt, now)}
            </time>
          </span>
        </span>
        <IconChevronRight
          size={14}
          className="shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      </button>
    </li>
  );
});
