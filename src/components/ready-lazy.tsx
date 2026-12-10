"use client";

import {
  type ComponentType,
  useEffect,
  useReducer,
  type ReactElement,
} from "react";

/*
 * A component whose code loads apart from the page, drawn the moment it is
 * wanted. `next/dynamic` suspends on the first render even when the code is
 * already here, and React then holds the reveal for up to 300 ms: a sheet or
 * dialog opened with a tap waited that long before it moved. This one renders
 * straight away once its code is in (preload it on idle or on intent), and
 * nothing until then. Client only: nothing on the server.
 */
export function readyLazy<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  name: string,
): ComponentType<Props> & { preload: () => Promise<void> } {
  let Loaded: ComponentType<Props> | null = null;
  let pending: Promise<void> | null = null;
  const preload = () =>
    (pending ??= load().then(
      (component) => {
        Loaded = component;
      },
      (error: unknown) => {
        // Tried again next time it is wanted.
        pending = null;
        console.error(
          `[gitdiagram] ${name} could not load: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    ));

  function ReadyLazy(props: Props): ReactElement | null {
    const [, loaded] = useReducer((count: number) => count + 1, 0);
    useEffect(() => {
      if (Loaded) return;
      let live = true;
      void preload().then(() => {
        if (live && Loaded) loaded();
      });
      return () => {
        live = false;
      };
    }, []);
    return Loaded ? <Loaded {...props} /> : null;
  }
  ReadyLazy.displayName = `ReadyLazy(${name})`;
  return Object.assign(ReadyLazy, { preload });
}
