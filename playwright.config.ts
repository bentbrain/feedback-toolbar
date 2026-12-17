import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // Tests run one at a time in each process; this lets CI shards split files by test.
  fullyParallel: true,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${process.env.FEEDBACK_E2E_PORT ?? '24320'}`,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'webkit-mobile',
      testMatch: ['theme.spec.ts', 'reactions.spec.ts', 'mobile.spec.ts'],
      use: { ...devices['iPhone 13'] },
    },
    { name: 'chromium', testIgnore: 'theme.spec.ts', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'chromium-native-dark',
      testMatch: 'theme.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        colorScheme: null,
        launchOptions: { args: ['--force-dark-mode'] },
      },
    },
  ],
});
