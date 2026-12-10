"use client";

import { useEffect } from "react";

/**
 * Holds the page still while `locked`: pins the body where it is, so
 * neither a finger (iOS Safari ignores overflow alone in places) nor the
 * wheel moves it, and puts the page back exactly there afterwards. A
 * desktop scrollbar keeps its place so nothing shifts sideways.
 */
export function useScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    const { documentElement: html, body } = document;
    const { scrollX, scrollY } = window;
    const hasScrollbar = window.innerWidth > html.clientWidth;
    const saved = {
      htmlOverflowY: html.style.overflowY,
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
    };
    if (hasScrollbar) html.style.overflowY = "scroll";
    body.style.position = "fixed";
    body.style.top = `${-scrollY}px`;
    body.style.left = `${-scrollX}px`;
    body.style.right = "0";
    body.style.width = "100%";
    return () => {
      html.style.overflowY = saved.htmlOverflowY;
      body.style.position = saved.position;
      body.style.top = saved.top;
      body.style.left = saved.left;
      body.style.right = saved.right;
      body.style.width = saved.width;
      window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
    };
  }, [locked]);
}
