"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { THEME_CONFIG } from "@/shared/constants/config";

export const THEME_MODES = ["light", "dark", "system"];
export const THEME_STYLES = ["glass", "solid", "classic"];
export const BACKGROUND_PRESETS = ["default", "plain", "warm", "mesh", "custom"];

// Accept only http(s), data:image, or same-origin relative URLs; escape for CSS url("...").
export function sanitizeBackgroundUrl(input) {
  const raw = String(input || "").trim();
  if (!raw || raw.length > 8192) return "";
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "";
  if (!/^(https?:\/\/|data:image\/|\/(?!\/))/i.test(raw)) return "";
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

const useThemeStore = create(
  persist(
    (set, get) => ({
      theme: THEME_CONFIG.defaultTheme,
      style: "glass",
      background: "default",
      customBackground: "",

      setTheme: (theme) => {
        const next = THEME_MODES.includes(theme) ? theme : "system";
        set({ theme: next });
        applyAppearance(get());
      },

      toggleTheme: () => {
        const currentTheme = get().theme;
        const next = currentTheme === "dark" ? "light" : "dark";
        set({ theme: next });
        applyAppearance(get());
      },

      setStyle: (style) => {
        const next = THEME_STYLES.includes(style) ? style : "glass";
        set({ style: next });
        applyAppearance(get());
      },

      setBackground: (background) => {
        const next = BACKGROUND_PRESETS.includes(background) ? background : "default";
        set({ background: next });
        applyAppearance(get());
      },

      setCustomBackground: (url) => {
        const safeInput = String(url || "").trim();
        const safe = sanitizeBackgroundUrl(safeInput);
        set({
          customBackground: safe,
          background: safe ? "custom" : get().background === "custom" ? "default" : get().background,
        });
        applyAppearance(get());
      },

      resetAppearance: () => {
        set({ theme: THEME_CONFIG.defaultTheme, style: "glass", background: "default", customBackground: "" });
        applyAppearance(get());
      },

      initTheme: () => {
        applyAppearance(get());
      },
    }),
    {
      name: THEME_CONFIG.storageKey,
    }
  )
);

// Apply theme + appearance to document root
export function applyAppearance({
  theme = "system",
  style = "glass",
  background = "default",
  customBackground = "",
} = {}) {
  if (typeof window === "undefined") return;

  const root = document.documentElement;
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
  const effectiveTheme = theme === "system" ? systemTheme : theme;

  root.classList.toggle("dark", effectiveTheme === "dark");
  root.setAttribute("data-theme-style", THEME_STYLES.includes(style) ? style : "glass");

  const safeBg = sanitizeBackgroundUrl(customBackground);
  const bg = background === "custom" && !safeBg ? "default" : background;
  root.setAttribute("data-theme-bg", BACKGROUND_PRESETS.includes(bg) ? bg : "default");

  if (bg === "custom" && safeBg) {
    root.style.setProperty("--app-bg-image", `url("${safeBg}")`);
  } else {
    root.style.removeProperty("--app-bg-image");
  }
}

export default useThemeStore;
