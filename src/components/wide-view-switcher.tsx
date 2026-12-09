"use client";

import { useSyncExternalStore } from "react";

import {
  currentWideView,
  DEFAULT_WIDE_VIEW,
  subscribeWideView,
  type WideViewId,
} from "~/features/diagram/wide-views";

/** The wide-diagram view on show: the default on the server, then
 *  whatever `?view=` asks for. */
export function useWideView(): WideViewId {
  return useSyncExternalStore(
    subscribeWideView,
    currentWideView,
    () => DEFAULT_WIDE_VIEW,
  );
}
