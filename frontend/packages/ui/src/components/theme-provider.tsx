"use client";

import { COLOR_VISION_KEY, paletteIds, readPreference, writePreference, type PaletteId } from "../lib/theme-storage";
import {
  COMPACT_DESKTOP_QUERY,
  DENSITY_STORAGE_KEY,
  parseDensity,
  type Density,
} from "../lib/workspace-density";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";

export type Theme = "light" | "dark" | "system";

export type { PaletteId } from "../lib/theme-storage";

export type ShellId = "default" | "css-art";
export type { Density } from "../lib/workspace-density";

export interface ThemeContextValue {
  theme: Theme;
  resolvedTheme: "light" | "dark";
  setTheme: (theme: Theme) => void;
  colorVisionSupport: boolean;
  setColorVisionSupport: (enabled: boolean) => void;
  palette: PaletteId;
  setPalette: (palette: PaletteId) => void;
  shell: ShellId;
  setShell: (shell: ShellId) => void;
  density: Density;
  setDensity: (density: Density) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const STORAGE_KEY = "lumiere-theme";
const PALETTE_STORAGE_KEY = "lumiere-palette";
const SHELL_STORAGE_KEY = "lumiere-shell";

function applyTheme(resolved: "light" | "dark") {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(resolved);
}

function parsePalette(raw: string | null): PaletteId {
  return paletteIds.find((id) => id === raw) ?? "default";
}

function parseShell(raw: string | null): ShellId {
  if (raw === "default" || raw === "css-art") return raw;
  return "default";
}

function applyPalette(id: PaletteId) {
  document.documentElement.dataset.palette = id;
}

function applyShell(id: ShellId) {
  document.documentElement.dataset.shell = id;
}

interface ThemeProviderProps {
  children: ReactNode;
  defaultTheme?: Theme;
  defaultPalette?: PaletteId;
  defaultShell?: ShellId;
  storageKey?: string;
  paletteStorageKey?: string;
  shellStorageKey?: string;
}

export function ThemeProvider({
  children,
  defaultTheme = "system",
  defaultPalette = "default",
  defaultShell = "default",
  storageKey = STORAGE_KEY,
  paletteStorageKey = PALETTE_STORAGE_KEY,
  shellStorageKey = SHELL_STORAGE_KEY,
}: ThemeProviderProps) {
  // Use undefined until browser storage is read so hydration matches SSR and
  // we never overwrite the pre-hydration theme/shell class before mount.
  const [theme, setThemeState] = useState<Theme>();
  const [colorVisionSupport, setColorVisionState] = useState<boolean>();
  const [palette, setPaletteState] = useState<PaletteId>();
  const [shell, setShellState] = useState<ShellId>();
  const [densityChoice, setDensityChoice] = useState<Density>();
  const [automaticDensity, setAutomaticDensity] = useState<Density>();
  const density = densityChoice ?? automaticDensity;
  const [systemTheme, setSystemTheme] = useState<"light" | "dark">();

  const activeTheme = theme ?? defaultTheme;
  const resolvedTheme: "light" | "dark" =
    activeTheme === "system" ? (systemTheme ?? "light") : activeTheme;
  const themeReady = theme !== undefined && (theme !== "system" || systemTheme !== undefined);

  useLayoutEffect(() => {
    setColorVisionState(readPreference(COLOR_VISION_KEY) === "true");
  }, []);

  useLayoutEffect(() => {
    if (colorVisionSupport !== undefined) {
      document.documentElement.toggleAttribute("data-color-vision", colorVisionSupport);
    }
  }, [colorVisionSupport]);

  const setColorVisionSupport = useCallback((enabled: boolean) => {
    writePreference(COLOR_VISION_KEY, String(enabled));
    setColorVisionState(enabled);
  }, []);

  useLayoutEffect(() => {
    const storedTheme = readPreference(storageKey) as Theme | null;
    if (storedTheme === "light" || storedTheme === "dark" || storedTheme === "system") {
      setThemeState(storedTheme);
    } else {
      setThemeState(defaultTheme);
    }
    const storedPalette = readPreference(paletteStorageKey);
    setPaletteState(storedPalette === null ? defaultPalette : parsePalette(storedPalette));
    const storedShell = readPreference(shellStorageKey);
    setShellState(storedShell === null ? defaultShell : parseShell(storedShell));
  }, [storageKey, paletteStorageKey, shellStorageKey, defaultTheme, defaultPalette, defaultShell]);

  useLayoutEffect(() => {
    // Preserve the pre-hydration theme class until preferences & system scheme load.
    if (themeReady) applyTheme(resolvedTheme);
  }, [themeReady, resolvedTheme]);

  useLayoutEffect(() => {
    // Preserve the palette set before hydration until local preferences are ready.
    if (palette) applyPalette(palette);
  }, [palette]);

  useLayoutEffect(() => {
    if (shell) applyShell(shell);
  }, [shell]);

  useLayoutEffect(() => {
    if (densityChoice) return;
    const saved = parseDensity(readPreference(DENSITY_STORAGE_KEY));
    if (saved) {
      setDensityChoice(saved);
      return;
    }
    const desktop = window.matchMedia(COMPACT_DESKTOP_QUERY);
    const update = () => setAutomaticDensity(desktop.matches ? "compact" : "comfortable");
    update();
    desktop.addEventListener("change", update);
    return () => desktop.removeEventListener("change", update);
  }, [densityChoice]);

  useLayoutEffect(() => {
    // Keep the pre-hydration attributes until preferences have actually loaded.
    if (!density) return;
    const root = document.documentElement;
    root.toggleAttribute("data-density-auto", !densityChoice);
    root.dataset.density = density;
  }, [density, densityChoice]);

  useLayoutEffect(() => {
    if (activeTheme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const updateSystemTheme = () => setSystemTheme(mq.matches ? "dark" : "light");
    updateSystemTheme();
    mq.addEventListener("change", updateSystemTheme);
    return () => mq.removeEventListener("change", updateSystemTheme);
  }, [activeTheme]);

  const setTheme = useCallback(
    (next: Theme) => {
      writePreference(storageKey, next);
      setThemeState(next);
    },
    [storageKey],
  );

  const setPalette = useCallback(
    (next: PaletteId) => {
      writePreference(paletteStorageKey, next);
      setPaletteState(next);
    },
    [paletteStorageKey],
  );

  const setShell = useCallback(
    (next: ShellId) => {
      writePreference(shellStorageKey, next);
      setShellState(next);
    },
    [shellStorageKey],
  );

  const setDensity = useCallback((next: Density) => {
    writePreference(DENSITY_STORAGE_KEY, next);
    setDensityChoice(next);
  }, []);

  return (
    <ThemeContext
      value={{
        theme: activeTheme,
        resolvedTheme,
        setTheme,
        colorVisionSupport: colorVisionSupport ?? false,
        setColorVisionSupport,
        palette: palette ?? defaultPalette,
        setPalette,
        shell: shell ?? defaultShell,
        setShell,
        density: density ?? "comfortable",
        setDensity,
      }}
    >
      {children}
    </ThemeContext>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within a ThemeProvider");
  return ctx;
}

export function useOptionalTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}
