declare const __APP_VERSION__: string;
interface Window {
  desktop?: {
    info: () => Promise<{ dataDir: string; version: string; closeAction: 'ask' | 'tray' | 'quit'; openAtLogin: boolean }>;
    setCloseAction: (v: 'ask' | 'tray' | 'quit') => Promise<void>;
    setOpenAtLogin: (v: boolean) => Promise<void>;
    openDataDir: () => Promise<void>;
    revealLog: () => Promise<void>;
  };
}
