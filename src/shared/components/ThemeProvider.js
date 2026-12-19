"use client";

import { useEffect } from "react";
import useThemeStore, { applyAppearance } from "@/store/themeStore";

export function ThemeProvider({ children }) {
  const initTheme = useThemeStore((state) => state.initTheme);

  useEffect(() => {
    initTheme();
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => {
      if (useThemeStore.getState().theme === "system") initTheme();
    };
    mediaQuery.addEventListener("change", handleChange);
    const unsubscribe = useThemeStore.subscribe((state) => applyAppearance(state));
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
      unsubscribe();
    };
  }, [initTheme]);

  return <>{children}</>;
}
