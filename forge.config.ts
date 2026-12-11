import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';

const config: ForgeConfig = {
  packagerConfig: {
    name: 'BABYMONSTER',
    executableName: 'BABYMONSTER',
    asar: {
      unpack: '**/*.node',
    },
    icon: './assets/icons/icon',
    extraResource: ['./assets/icons', './.env.example'],
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({
      name: 'BABYMONSTER',
      authors: 'BABYMONSTER Desktop Operator',
      description: 'Autonomous Windows 11 Desktop AI Agent powered by Gemini and Windows UI Automation.',
      setupIcon: './assets/icons/icon.ico',
      setupExe: 'BABYMONSTER-Setup.exe',
      noMsi: true,
    }),
    new MakerZIP({}, ['win32']),
  ],
};

export default config;
