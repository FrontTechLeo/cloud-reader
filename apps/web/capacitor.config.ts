import type { CapacitorConfig } from '@capacitor/cli';

const isRelease = process.env.CAPACITOR_BUILD_MODE === 'release';
const rawServerUrl = process.env.CAPACITOR_SERVER_URL?.trim();
// Only allow remote H5 / live-reload URLs for non-release builds.
const serverUrl = !isRelease && rawServerUrl ? rawServerUrl : undefined;
const isHttpDevServer = Boolean(serverUrl && serverUrl.startsWith('http://'));

const config: CapacitorConfig = {
  appId: 'io.github.fronttechleo.cloudreader',
  appName: 'Cloud Reader',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    ...(serverUrl
      ? {
          url: serverUrl,
          cleartext: isHttpDevServer,
        }
      : {}),
  },
  android: {
    allowMixedContent: isHttpDevServer,
  },
};

export default config;
