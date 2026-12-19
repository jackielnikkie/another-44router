"use client";

import { useEffect, useMemo, useRef } from "react";

// Ambient animated backdrop for the login screen: slow aurora blobs, a soft
// perspective grid and drifting particles. Pointer/touch movement adds subtle
// parallax; reduced-motion users get the static composition.
export default function LoginBackdrop() {
  const ref = useRef(null);
  const particles = useMemo(
    () =>
      Array.from({ length: 14 }, (_, i) => ({
        left: `${(i * 37 + 11) % 100}%`,
        top: `${(i * 53 + 7) % 100}%`,
        size: i % 4 === 0 ? 3 : 2,
        delay: `${(i % 7) * 0.9}s`,
        duration: `${12 + (i % 5) * 2.2}s`,
        opacity: i % 3 === 0 ? 0.55 : 0.3,
      })),
    [],
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let raf = 0;
    const apply = (x, y) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        el.style.setProperty("--mx", (x - 0.5).toFixed(3));
        el.style.setProperty("--my", (y - 0.5).toFixed(3));
      });
    };
    const onPointer = (event) => {
      apply(event.clientX / window.innerWidth, event.clientY / window.innerHeight);
    };
    const onTouch = (event) => {
      const touch = event.touches?.[0];
      if (touch) apply(touch.clientX / window.innerWidth, touch.clientY / window.innerHeight);
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("touchmove", onTouch, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("touchmove", onTouch);
    };
  }, []);

  return (
    <div ref={ref} className="login-backdrop" aria-hidden="true">
      <div className="login-orb-layer">
        <span className="login-orb login-orb-1" />
        <span className="login-orb login-orb-2" />
        <span className="login-orb login-orb-3" />
      </div>
      <div className="login-grid" />
      <div className="login-particles">
        {particles.map((p, i) => (
          <span
            key={i}
            style={{
              left: p.left,
              top: p.top,
              width: p.size,
              height: p.size,
              opacity: p.opacity,
              animationDelay: p.delay,
              animationDuration: p.duration,
            }}
          />
        ))}
      </div>
      <div className="login-vignette" />
    </div>
  );
}
