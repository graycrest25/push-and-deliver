export type Bounds = {
  north: number;
  south: number;
  east: number;
  west: number;
};
export type OfficeState = {
  stateId: string;
  name: string;
  initialBounds: Bounds;
};
export type Viewport = {
  stateId: string;
  zoom: number;
  bounds: Bounds;
  key: string;
};
export type RiderStatus = "online" | "stale_gps" | "offline";
export type Counts = { online: number; staleGps: number; offline: number };
export type Rider = {
  riderId: string;
  displayName: string;
  status: RiderStatus;
  latitude: number;
  longitude: number;
  observedAt: string;
  accuracyMeters: number;
  positionVersion: string;
};
export type Cluster = {
  clusterId: string;
  centroid: { latitude: number; longitude: number };
  bounds: Bounds;
  counts: Counts;
};

type FrameDetails = { revision: number; generatedAt: string; counts: Counts };
type ClusterFrame = FrameDetails & { mode: "clusters"; clusters: Cluster[] };
type RiderSnapshot = FrameDetails & { mode: "riders"; riders: Rider[] };
type RiderUpdate = FrameDetails & {
  mode: "riders";
  upserts: Rider[];
  removedRiderIds: string[];
};
export type MapFrame =
  | { type: "snapshot"; data: ClusterFrame | RiderSnapshot }
  | { type: "update"; data: ClusterFrame | RiderUpdate };
export type View = (ClusterFrame | RiderSnapshot) & { viewport: Viewport };

export const statePath = "/v1/admin/riders/map/states";
export const maxZoom = 17;
export const statusLabels: Record<RiderStatus, string> = {
  online: "Online",
  stale_gps: "Stale GPS",
  offline: "Offline",
};

export function viewportFor(
  stateId: string,
  zoom: number,
  bounds: Bounds,
): Viewport {
  const key = JSON.stringify([
    stateId,
    zoom,
    ...[bounds.north, bounds.south, bounds.east, bounds.west].map((value) =>
      Math.round(value * 100_000),
    ),
  ]);
  return { stateId, zoom, bounds, key };
}

export function contains({ north, south, east, west }: Bounds, rider: Rider) {
  return (
    rider.latitude >= south &&
    rider.latitude <= north &&
    rider.longitude >= west &&
    rider.longitude <= east
  );
}

export function countRiders(counts: Counts, status: RiderStatus | null = null) {
  if (status) return counts[status === "stale_gps" ? "staleGps" : status];
  return counts.online + counts.staleGps + counts.offline;
}

export function applyMapFrame(
  previous: View | null,
  frame: MapFrame,
  viewport: Viewport,
): View | null {
  const data = frame.data;
  if (frame.type === "snapshot") return { ...frame.data, viewport };
  if (
    !previous ||
    previous.mode !== data.mode ||
    data.revision !== previous.revision + 1
  )
    return null;
  if (frame.data.mode === "clusters") return { ...frame.data, viewport };
  if (previous.mode !== "riders") return null;
  const { upserts, removedRiderIds, ...details } = frame.data;
  if (!upserts.length && !removedRiderIds.length)
    return { ...details, viewport, riders: previous.riders };
  const riders = new Map(
    previous.riders.map((rider) => [rider.riderId, rider]),
  );
  for (const rider of upserts) riders.set(rider.riderId, rider);
  for (const id of removedRiderIds) riders.delete(id);
  return { ...details, viewport, riders: [...riders.values()] };
}
