import type { Bounds } from "./model";

export type MapPoint = { lat: number; lng: number };
export type MapListener = { remove(): void };
export type GoogleMap = {
  fitBounds(bounds: Bounds, padding: number): void;
  addListener(
    event: "bounds_changed" | "idle",
    callback: () => void,
  ): MapListener;
  getBounds(): { toJSON(): Bounds } | undefined;
  getZoom(): number | undefined;
};
type Overlay = {
  setMap(map: GoogleMap | null): void;
  getPanes(): { overlayMouseTarget: HTMLElement } | null;
  getProjection():
    | {
        fromLatLngToDivPixel(point: MapPoint): { x: number; y: number } | null;
      }
    | undefined;
};
export type MapsLibrary = {
  Map: new (
    container: HTMLElement,
    options: {
      center: MapPoint;
      zoom: number;
      minZoom: number;
      maxZoom: number;
      isFractionalZoomEnabled: boolean;
      clickableIcons: boolean;
      fullscreenControl: boolean;
      mapTypeControl: boolean;
      streetViewControl: boolean;
      keyboardShortcuts: boolean;
      gestureHandling: "cooperative";
    },
  ) => GoogleMap;
  OverlayView: {
    new (): Overlay;
    preventMapHitsFrom(element: HTMLElement): void;
  };
};

type MapsWindow = Window & {
  google?: { maps?: MapsLibrary };
  pndRiderMapLoaded?: () => void;
  gm_authFailure?: () => void;
};
export const mapsAuthFailure = "pnd-google-maps-auth-failure";
let loading: Promise<MapsLibrary> | undefined;

export function loadGoogleMaps(): Promise<MapsLibrary> {
  const browser = window as MapsWindow;
  if (loading) return loading;
  if (browser.google?.maps?.Map && browser.google.maps.OverlayView)
    return Promise.resolve(browser.google.maps);

  const key = process.env.PUBLIC_GOOGLE_MAPS_API_KEY?.trim();
  if (!key)
    return Promise.reject(
      new Error("Google Maps is not configured for this dashboard."),
    );

  loading = loadMapScript(browser, key).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

function loadMapScript(browser: MapsWindow, key: string) {
  return new Promise<MapsLibrary>((resolve, reject) => {
    const script = document.createElement("script");
    const query = new URLSearchParams({
      key,
      loading: "async",
      callback: "pndRiderMapLoaded",
      v: "quarterly",
    });
    const failure = (message = "Google Maps could not load.") => {
      window.clearTimeout(timeout);
      delete browser.pndRiderMapLoaded;
      script.remove();
      reject(new Error(message));
    };
    const timeout = window.setTimeout(() => failure(), 15_000);
    const previous = browser.gm_authFailure;
    browser.gm_authFailure = () => {
      failure("Google Maps could not authorize this dashboard.");
      window.dispatchEvent(new Event(mapsAuthFailure));
      previous?.();
    };
    browser.pndRiderMapLoaded = () => {
      const maps = browser.google?.maps;
      if (!maps?.Map || !maps.OverlayView) return failure();
      window.clearTimeout(timeout);
      delete browser.pndRiderMapLoaded;
      resolve(maps);
    };
    script.async = true;
    script.onerror = () => {
      browser.gm_authFailure = previous;
      failure();
    };
    script.src = `https://maps.googleapis.com/maps/api/js?${query}`;
    document.head.appendChild(script);
  });
}
