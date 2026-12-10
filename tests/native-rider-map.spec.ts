import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";

const protocol = "pnd.realtime.v1";
const counts = { online: 1, staleGps: 1, offline: 1 };
const initialBounds = { north: 6.64, south: 6.57, east: 3.4, west: 3.33 };
const clusterBounds = { north: 6.61, south: 6.59, east: 3.38, west: 3.34 };
const fixtureMap = `(() => {
  class FakeMap {
    constructor(root) {
      this.root = root;
      this.events = {};
      this.overlays = new Set();
      new ResizeObserver(() => this.overlays.forEach((overlay) => overlay.draw())).observe(root);
    }
    fitBounds(bounds) {
      this.bounds = bounds;
      this.zoom = bounds.north - bounds.south > .05 ? 12 : 15;
      queueMicrotask(() => this.events.idle?.());
    }
    getBounds() { return { toJSON: () => ({ ...this.bounds }) }; }
    getZoom() { return this.zoom; }
    addListener(name, callback) {
      this.events[name] = callback;
      return { remove: () => delete this.events[name] };
    }
  }
  class OverlayView {
    static preventMapHitsFrom() {}
    setMap(map) {
      this.map?.overlays.delete(this);
      this.map = map;
      if (map) { map.overlays.add(this); this.onAdd(); this.draw(); }
      else this.onRemove();
    }
    getPanes() { return { overlayMouseTarget: this.map.root }; }
    getProjection() {
      return { fromLatLngToDivPixel: ({ lat, lng }) => ({
        x: ((lng - this.map.bounds.west) / (this.map.bounds.east - this.map.bounds.west)) * this.map.root.clientWidth,
        y: ((this.map.bounds.north - lat) / (this.map.bounds.north - this.map.bounds.south)) * this.map.root.clientHeight,
      }) };
    }
  }
  window.google = { maps: { Map: FakeMap, OverlayView } };
  window.pndRiderMapLoaded();
})();`;

async function signIn(page: Page, adminType = "regular") {
  await fetch("http://127.0.0.1:4319/control", {
    method: "POST",
    body: JSON.stringify({ reset: true, latest: true, adminType }),
  });
  await page.goto("/sign-in");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.test");
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page.locator("#workspace-content")).toBeVisible();
}

const riders = [
  {
    riderId: "online",
    displayName: "Sample Online",
    status: "online",
    latitude: 6.595,
    longitude: 3.35,
  },
  {
    riderId: "stale",
    displayName: "Sample Stale",
    status: "stale_gps",
    latitude: 6.603,
    longitude: 3.355,
  },
  {
    riderId: "offline",
    displayName: "Sample Offline",
    status: "offline",
    latitude: 6.6,
    longitude: 3.365,
  },
].map((rider, index) => ({
  ...rider,
  observedAt: new Date(Date.now() - index * 240_000).toISOString(),
  accuracyMeters: 12,
  positionVersion: "90071992547409921",
}));

type Message = {
  id: string;
  type: string;
  data: {
    ticket?: string;
    stateId?: string;
    subscriptionId?: string;
    bounds?: typeof initialBounds;
    zoom?: number;
  };
};
type Subscription = { ws: WebSocketRoute; message: Message; at: number };
const frame = (mode: "riders" | "clusters", data: object, revision = 1) => ({
  mode,
  counts,
  generatedAt: new Date().toISOString(),
  revision,
  ...data,
});
function send(
  entry: Subscription,
  type: "snapshot" | "update" | "error",
  data: object,
) {
  entry.ws.send(
    JSON.stringify({
      protocol,
      type,
      subscriptionId: entry.message.data.subscriptionId,
      ...(type === "error" ? { error: data } : { data }),
    }),
  );
}

async function mockGateway(page: Page) {
  const subscriptions: Subscription[] = [];
  const messages: Message[] = [];
  await page.routeWebSocket(
    /^wss:\/\/(?:returned-gateway|realtime)\.example\.test\/v1\/realtime\/map-test$/,
    (ws) => {
      ws.onMessage((raw) => {
        const message: Message = JSON.parse(String(raw));
        // Match the gateway request ID rule before acknowledging any command.
        if (!/^[A-Za-z0-9._:-]{8,128}$/.test(message.id)) {
          ws.close({ code: 1008, reason: "invalid request ID" });
          return;
        }
        messages.push(message);
        if (message.type === "authenticate") {
          ws.send(
            JSON.stringify({
              protocol,
              type: "authenticated",
              id: message.id,
              data: { expiresAt: new Date(Date.now() + 900_000).toISOString() },
            }),
          );
        }
        if (message.type === "subscribe")
          subscriptions.push({ ws, message, at: Date.now() });
      });
    },
  );
  return { subscriptions, messages };
}

test("live map renders the current viewport, moves bikes and recovers with a fresh ticket", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.route("https://maps.googleapis.com/maps/api/js?*", (route) => {
    if (!process.env.PND_REAL_MAP)
      expect(new URL(route.request().url()).searchParams.get("key")).toBe(
        "maps-test-key",
      );
    return route.fulfill({ contentType: "text/javascript", body: fixtureMap });
  });
  const { subscriptions, messages } = await mockGateway(page);
  await page.getByRole("link", { name: "Live rider map", exact: true }).click();
  const stateDropdown = page.getByRole("combobox", { name: "State" });
  await expect(stateDropdown).toHaveText("Lagos");
  await expect.poll(() => subscriptions.length).toBe(1);
  expect(subscriptions[0].ws.url()).toBe(
    "wss://returned-gateway.example.test/v1/realtime/map-test",
  );
  expect(messages[0]).toMatchObject({
    id: "rider-map-auth-1",
    type: "authenticate",
    data: { ticket: "map-ticket-1" },
  });
  expect(subscriptions[0].message.id).toBe("rider-map-map-request-2");
  expect(subscriptions[0].message.data).toMatchObject({
    subscriptionId: "map-view-1",
    stateId: "Lagos",
    bounds: initialBounds,
    zoom: 12,
  });
  send(
    subscriptions[0],
    "snapshot",
    frame("clusters", {
      clusters: [
        {
          clusterId: "first",
          centroid: { latitude: 6.6, longitude: 3.36 },
          bounds: clusterBounds,
          counts,
        },
      ],
    }),
  );
  await expect(
    page.getByText("Zoom in to see individual riders."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Zoom to 3 riders" }).click();
  await expect.poll(() => subscriptions.length).toBe(2);
  expect(subscriptions[1].at - subscriptions[0].at).toBeGreaterThanOrEqual(
    1000,
  );
  expect(messages[2]).toMatchObject({
    id: "rider-map-unsubscribe-3",
    type: "unsubscribe",
    data: { subscriptionId: subscriptions[0].message.data.subscriptionId },
  });
  send(subscriptions[1], "snapshot", frame("riders", { riders }));
  const offline = page.getByRole("button", { name: "Sample Offline, Offline" });
  await expect(offline).toBeVisible();
  await expect(offline.locator("img")).toHaveAttribute(
    "src",
    "/rider-map-bike.png",
  );
  await expect(offline).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(offline).toHaveCSS("box-shadow", "none");
  const bikeFilters = await page
    .locator(".rider-map-bike")
    .evaluateAll((bikes) => bikes.map((bike) => getComputedStyle(bike).filter));
  expect(new Set(bikeFilters).size).toBe(3);
  await expect(page.getByText("Signed in successfully")).toBeHidden();
  await page.screenshot({
    path: "test-results/live-rider-map-fixture-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Riders in this view", exact: true })
    .click();
  await expect(page.getByText("Sample Stale", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/live-rider-map-fixture-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await offline.click();
  const details = page.getByRole("dialog", { name: "Sample Offline" });
  await expect(details.getByText("Rider ID offline")).toBeVisible();
  await expect(details.getByText("GPS accuracy")).toBeVisible();
  await expect(details.getByText("offline@example.test")).toBeVisible();
  await expect(details.getByText("TEST-001")).toBeVisible();
  await expect(
    details.getByRole("link", { name: "Open rider profile" }),
  ).toHaveAttribute("href", "/riders/offline");
  await expect
    .poll(() =>
      details.evaluate((panel) =>
        Math.round(panel.getBoundingClientRect().right - innerWidth),
      ),
    )
    .toBe(0);
  await page.screenshot({
    path: "test-results/live-rider-map-rider-details.png",
    animations: "disabled",
  });
  await details.getByRole("button", { name: "Close", exact: true }).click();
  await expect(details).toBeHidden();
  await expect(offline).toBeFocused();
  await page.getByRole("button", { name: "Offline 1" }).click();
  await expect(page.locator(".rider-map-pin")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Online 1" })).toBeVisible();
  send(subscriptions[0], "snapshot", frame("riders", { riders: [] }, 9));
  send(
    subscriptions[1],
    "update",
    frame(
      "riders",
      {
        upserts: [
          {
            ...riders[2],
            longitude: 3.3651,
            positionVersion: "90071992547409922",
          },
        ],
        removedRiderIds: [],
      },
      2,
    ),
  );
  await expect
    .poll(() =>
      offline.evaluate((pin) =>
        Math.round(
          parseFloat(getComputedStyle(pin.querySelector("img")!).rotate),
        ),
      ),
    )
    .toBe(270);
  await expect(offline).toHaveAttribute("data-status", "offline");

  send(
    subscriptions[1],
    "update",
    frame("riders", { upserts: [], removedRiderIds: ["offline"] }, 4),
  );
  await expect.poll(() => subscriptions.length).toBe(3);
  send(subscriptions[2], "snapshot", frame("riders", { riders }));
  await subscriptions[2].ws.close();
  await expect(page.locator(".rider-map-pin")).toHaveCount(0);
  await expect(page.getByText("Reconnecting", { exact: true })).toBeVisible();
  await expect.poll(() => subscriptions.length).toBe(4);
  expect(subscriptions[3].ws.url()).toBe(
    "wss://realtime.example.test/v1/realtime/map-test",
  );
  expect(
    messages.filter(({ type }) => type === "authenticate").at(-1)?.data.ticket,
  ).toBe("map-ticket-2");
  send(subscriptions[3], "snapshot", frame("riders", { riders }));
  await expect(offline).toBeVisible();

  await stateDropdown.click();
  await expect(page.getByRole("option")).toHaveText(["Lagos", "FCT", "Oyo"]);
  await page.getByRole("option", { name: "Oyo" }).click();
  await expect(stateDropdown).toHaveText("Oyo");
  await expect(page.locator(".rider-map-pin")).toHaveCount(0);
  await expect.poll(() => subscriptions.length).toBe(5);
  expect(subscriptions[4].message.data).toMatchObject({
    stateId: "Oyo",
    bounds: { north: 7.49, south: 7.31, east: 4, west: 3.82 },
  });
  send(subscriptions[4], "error", { code: "forbidden" });
  await expect(
    page.getByText("Your account no longer has access to the live rider map."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Offline —" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("customer care cannot open the map or mint dashboard realtime tickets", async ({
  page,
}) => {
  await signIn(page, "customercare");
  await page.goto("/live-rider-map");
  await expect(page).toHaveURL(/\/support-tickets$/);
  await expect(
    page.getByRole("link", { name: "Live rider map", exact: true }),
  ).toHaveCount(0);
  const status = await page.evaluate(async () => {
    const response = await fetch("/api/proxy/v1/realtime/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    return response.status;
  });
  expect(status).toBe(403);
});

test("Google Maps renders the rider pins on desktop and mobile", async ({
  page,
}) => {
  test.skip(
    !process.env.PND_REAL_MAP,
    "Run with the configured Google Maps browser key",
  );
  test.setTimeout(90_000);
  await signIn(page);
  const { subscriptions } = await mockGateway(page);
  await page.goto("/live-rider-map");
  await expect(page.locator(".gm-style")).toBeVisible();
  await expect
    .poll(() => subscriptions.length, { timeout: 20_000 })
    .toBeGreaterThan(0);
  send(subscriptions.at(-1)!, "snapshot", frame("riders", { riders }));
  await expect(page.locator(".rider-map-pin")).toHaveCount(3);
  await page.screenshot({
    path: "test-results/live-rider-map-desktop.png",
    fullPage: true,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Riders in this view", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Riders in this view", exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/live-rider-map-mobile.png",
    fullPage: true,
  });
});
