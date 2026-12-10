declare const __APP_VERSION__: string;
interface Window {
  desktop?: {
    info: () => Promise<{ dataDir: string; version: string; closeAction: 'ask' | 'tray' | 'quit'; openAtLogin: boolean; portable?: boolean; appDir?: string; userDir?: string; migratedFrom?: string | null; settingsFile?: string }>;
    setCloseAction: (v: 'ask' | 'tray' | 'quit') => Promise<void>;
    setOpenAtLogin: (v: boolean) => Promise<void>;
    openDataDir: () => Promise<void>;
    revealLog: () => Promise<void>;
    dataDirs: () => Promise<{ current: DirInfo & { size: number }; askOnStart: boolean; history: (DirInfo & { lastUsed: string; current: boolean })[] }>;
    pickDir: (title?: string) => Promise<DirInfo | null>;
    associateFiles: () => Promise<{ ok: boolean; reason?: string; exe?: string }>;
    relaunch: () => Promise<void>;
    pickFile: (opts?: { title?: string; filters?: { name: string; extensions: string[] }[] }) => Promise<{ path: string } | null>;
    planDataDir: (dir: string, mode: 'open' | 'copy') => Promise<DirPlan>;
    switchDataDir: (dir: string, mode: 'open' | 'copy', restart?: boolean) => Promise<DirPlan & { restarting?: boolean }>;
    forgetDataDir: (dir: string) => Promise<boolean>;
    setAskDataDir: (v: boolean) => Promise<boolean>;
  };
}
type DirInfo = { path: string; exists: boolean; hasData: boolean; empty: boolean; writable: boolean; free: number | null };
type DirPlan = { ok: boolean; reason?: string; mode?: 'open' | 'copy'; target?: string; hasData?: boolean; exists?: boolean; size?: number; free?: number | null };
declare module '*?raw' { const s: string; export default s; }
