import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  testIgnore: "**/standalone-reference/**",
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://localhost:4320",
    trace: "retain-on-failure",
    channel: ["chromium", "chrome"].includes(
      process.env.PLAYWRIGHT_CHANNEL || "",
    )
      ? process.env.PLAYWRIGHT_CHANNEL
      : undefined,
  },
  webServer: [
    {
      command: "node tests/harness/build.cjs && node tests/native-auth-api.mjs",
      url: "http://127.0.0.1:4319/health",
      timeout: 180000,
      reuseExistingServer: false,
    },
    {
      command: "npm run dev -- --port 4320",
      url: "http://localhost:4320/sign-in",
      env: {
        BASE_URL: "http://127.0.0.1:4319",
        REALTIME_BROWSER_ORIGIN: "https://realtime.example.test",
        ...(!process.env.PND_REAL_MAP && {
          PUBLIC_GOOGLE_MAPS_API_KEY: "maps-test-key",
        }),
        NEXT_TELEMETRY_DISABLED: "1",
        ADMIN_TEST_BUILD: "1",
      },
      reuseExistingServer: false,
      timeout: 120000,
    },
  ],
});
