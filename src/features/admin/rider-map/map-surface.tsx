import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { IconPlus } from "@tabler/icons-react";
import {
  loadGoogleMaps,
  mapsAuthFailure,
  type GoogleMap,
  type MapPoint,
  type MapsLibrary,
} from "./google-maps";
import {
  countRiders,
  maxZoom,
  statusLabels,
  viewportFor,
  type Cluster,
  type OfficeState,
  type Rider,
  type RiderStatus,
  type Viewport,
} from "./model";

type MapInstance = { map: GoogleMap; maps: MapsLibrary };
type SurfaceProps = {
  office: OfficeState;
  riders: Rider[];
  clusters: Cluster[];
  filter: RiderStatus | null;
  selected: string | null;
  selectRider: (riderId: string, trigger: HTMLButtonElement) => void;
  onViewport: (viewport: Viewport, settled: boolean) => void;
  onError: (error: string) => void;
};

export function MapSurface({
  office,
  riders,
  clusters,
  filter,
  selected,
  selectRider,
  onViewport,
  onError,
}: SurfaceProps) {
  const container = useRef<HTMLDivElement>(null);
  const [instance, setInstance] = useState<MapInstance>();
  const [clusterMessage, setClusterMessage] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let disposed = false;
    const element = container.current!;
    const authFailed = () =>
      onError("Google Maps could not authorize this dashboard.");
    window.addEventListener(mapsAuthFailure, authFailed);
    void loadGoogleMaps()
      .then((maps) => {
        if (disposed) return;
        const map = new maps.Map(element, {
          center: { lat: 9.08, lng: 8.67 },
          zoom: 6,
          minZoom: 3,
          maxZoom,
          isFractionalZoomEnabled: false,
          clickableIcons: false,
          fullscreenControl: false,
          mapTypeControl: false,
          streetViewControl: false,
          keyboardShortcuts: true,
          gestureHandling: "cooperative",
        });
        setInstance({ map, maps });
      })
      .catch((error: Error) => {
        if (!disposed) onError(error.message);
      });
    return () => {
      disposed = true;
      window.removeEventListener(mapsAuthFailure, authFailed);
      element.replaceChildren();
    };
  }, [onError]);

  useLayoutEffect(() => {
    if (!instance) return;
    const { map } = instance;
    let fitting = true;
    let animation = 0;
    let trailing: number | undefined;
    let deadline: number | undefined;
    let candidate: Viewport | null = null;
    let lastSubmitted: string | undefined;

    const capture = () => {
      const bounds = map.getBounds()?.toJSON();
      const zoom = map.getZoom();
      if (!bounds || zoom === undefined || bounds.north <= bounds.south)
        return null;
      // Wrapped views have two longitude segments. Nigerian states sit east of Greenwich.
      if (bounds.west > bounds.east) {
        if (bounds.east >= 2) bounds.west = -180;
        else bounds.east = 180;
      }
      if (bounds.west >= bounds.east) return null;
      return viewportFor(
        office.stateId,
        Math.min(maxZoom, Math.max(0, Math.floor(zoom))),
        bounds,
      );
    };
    const clearTimers = () => {
      window.clearTimeout(trailing);
      window.clearTimeout(deadline);
      deadline = undefined;
    };
    const flush = () => {
      clearTimers();
      if (candidate && lastSubmitted !== candidate.key) {
        lastSubmitted = candidate.key;
        onViewport(candidate, true);
      }
    };
    const boundsListener = map.addListener("bounds_changed", () => {
      if (fitting || animation) return;
      animation = window.requestAnimationFrame(() => {
        animation = 0;
        const next = capture();
        if (!next || next.key === candidate?.key) return;
        candidate = next;
        onViewport(next, false);
        window.clearTimeout(trailing);
        trailing = window.setTimeout(flush, 250);
        deadline ??= window.setTimeout(flush, 750);
      });
    });
    const idleListener = map.addListener("idle", () => {
      fitting = false;
      window.cancelAnimationFrame(animation);
      animation = 0;
      candidate = capture();
      if (candidate) onViewport(candidate, false);
      flush();
      setReady(true);
      setClusterMessage("");
    });
    map.fitBounds(office.initialBounds, 34);
    return () => {
      clearTimers();
      window.cancelAnimationFrame(animation);
      boundsListener.remove();
      idleListener.remove();
    };
  }, [instance, office, onViewport]);

  return (
    <div className="relative min-w-0 flex-1 bg-muted">
      <div
        ref={container}
        aria-label={`Map of ${office.name}`}
        className="absolute inset-0"
      />
      {!ready && (
        <div
          className="pointer-events-none absolute inset-x-0 top-5 mx-auto w-fit rounded-md border bg-card px-3 py-2 text-sm text-muted-foreground shadow-sm"
          role="status"
        >
          Loading Google Maps…
        </div>
      )}
      {instance &&
        riders.map((rider) => (
          <RiderPin
            key={rider.riderId}
            instance={instance}
            rider={rider}
            selected={rider.riderId === selected}
            onSelect={selectRider}
          />
        ))}
      {instance &&
        clusters.map((cluster) => (
          <MapOverlay
            key={cluster.clusterId}
            instance={instance}
            point={{
              lat: cluster.centroid.latitude,
              lng: cluster.centroid.longitude,
            }}
          >
            <button
              type="button"
              className="rider-map-cluster"
              aria-label={`Zoom to ${countRiders(cluster.counts, filter)} ${filter ? statusLabels[filter].toLowerCase() + " " : ""}riders`}
              onClick={() => {
                if ((instance.map.getZoom() ?? 0) >= maxZoom) {
                  setClusterMessage(
                    "These riders are grouped in the same area at maximum zoom.",
                  );
                  return;
                }
                instance.map.fitBounds(cluster.bounds, 54);
              }}
              data-status={filter ?? undefined}
            >
              {countRiders(cluster.counts, filter).toLocaleString()}
              <IconPlus aria-hidden="true" size={13} stroke={2} />
            </button>
          </MapOverlay>
        ))}
      {clusterMessage && (
        <div
          role="status"
          className="pointer-events-none absolute inset-x-4 top-5 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-md border bg-card p-2 px-3 text-sm shadow-sm"
        >
          {clusterMessage}
        </div>
      )}
    </div>
  );
}

const RiderPin = memo(function RiderPin({
  instance,
  rider,
  selected,
  onSelect,
}: {
  instance: MapInstance;
  rider: Rider;
  selected: boolean;
  onSelect: (id: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <MapOverlay
      instance={instance}
      point={{ lat: rider.latitude, lng: rider.longitude }}
      version={rider.positionVersion}
      selected={selected}
    >
      <button
        type="button"
        className="rider-map-pin"
        data-status={rider.status}
        aria-label={`${rider.displayName}, ${statusLabels[rider.status]}`}
        aria-haspopup="dialog"
        aria-expanded={selected}
        onClick={(event) => onSelect(rider.riderId, event.currentTarget)}
      >
        {/* The app's tracking artwork faces south at zero rotation. */}
        <img
          src="/rider-map-bike.png"
          alt=""
          draggable={false}
          className="rider-map-bike"
        />
      </button>
    </MapOverlay>
  );
});

function MapOverlay({
  instance,
  point,
  version,
  selected,
  children,
}: {
  instance: MapInstance;
  point: MapPoint;
  version?: string;
  selected?: boolean;
  children: ReactNode;
}) {
  const [node] = useState(() => {
    const element = document.createElement("div");
    element.className = "rider-map-overlay";
    return element;
  });
  const position = useRef(point);
  const courseOrigin = useRef(point);
  const previousVersion = useRef(version);
  const draw = useRef<(() => void) | undefined>();
  const animation = useRef(0);
  const rotation = useRef(180);

  useLayoutEffect(() => {
    const overlay = new (class extends instance.maps.OverlayView {
      onAdd() {
        this.getPanes()?.overlayMouseTarget.append(node);
      }
      draw() {
        const pixel = this.getProjection()?.fromLatLngToDivPixel(
          position.current,
        );
        if (pixel)
          node.style.transform = `translate(${pixel.x}px, ${pixel.y}px)`;
      }
      onRemove() {
        node.remove();
      }
    })();
    draw.current = () => overlay.draw();
    instance.maps.OverlayView.preventMapHitsFrom(node);
    overlay.setMap(instance.map);
    return () => {
      window.cancelAnimationFrame(animation.current);
      draw.current = undefined;
      overlay.setMap(null);
    };
  }, [instance, node]);

  useLayoutEffect(() => {
    node.style.zIndex = selected ? "2" : "";
  }, [node, selected]);

  useLayoutEffect(() => {
    const target = { lat: point.lat, lng: point.lng };
    const from = position.current;
    const oldVersion = previousVersion.current;
    if (
      version === oldVersion &&
      target.lat === from.lat &&
      target.lng === from.lng
    )
      return;
    // A rerender during an animation with the same fix must not restart its movement.
    if (version && version === oldVersion) return;
    previousVersion.current = version;
    window.cancelAnimationFrame(animation.current);
    const movement = direction(from, target);
    const newer =
      version &&
      oldVersion &&
      (version.length > oldVersion.length ||
        (version.length === oldVersion.length && version > oldVersion));
    const course = newer ? direction(courseOrigin.current, target) : null;
    if (course && course.distance >= 3) {
      const change =
        ((((course.rotation - rotation.current) % 360) + 540) % 360) - 180;
      rotation.current += change;
      courseOrigin.current = target;
      node.style.setProperty("--bike-rotation", `${rotation.current}deg`);
    }
    if (!newer) courseOrigin.current = target;
    if (
      !newer ||
      movement.distance < 3 ||
      movement.distance > 1000 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      position.current = target;
      draw.current?.();
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / 350);
      const weight = 1 - (1 - progress) ** 3;
      position.current =
        progress === 1
          ? target
          : {
              lat: from.lat + (target.lat - from.lat) * weight,
              lng: from.lng + (target.lng - from.lng) * weight,
            };
      draw.current?.();
      if (progress < 1) animation.current = window.requestAnimationFrame(step);
    };
    animation.current = window.requestAnimationFrame(step);
  }, [point.lat, point.lng, version, node]);

  return createPortal(children, node);
}

function direction(from: MapPoint, to: MapPoint) {
  const radians = Math.PI / 180;
  const startLat = from.lat * radians;
  const endLat = to.lat * radians;
  const longitude = (to.lng - from.lng) * radians;
  const y = Math.sin(longitude) * Math.cos(endLat);
  const x =
    Math.cos(startLat) * Math.sin(endLat) -
    Math.sin(startLat) * Math.cos(endLat) * Math.cos(longitude);
  const distance =
    6_371_000 *
    Math.hypot(
      endLat - startLat,
      longitude * Math.cos((startLat + endLat) / 2),
    );
  return { distance, rotation: Math.atan2(y, x) / radians + 180 };
}
