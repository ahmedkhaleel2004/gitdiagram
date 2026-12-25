// Carves the home page's examples off the page's own thread (carvings.ts).
import {
  carveBest,
  measureFrom,
  type CarveJob,
  type Carving,
  type TextWidth,
} from "./carve";

export interface CarveRequest {
  job: CarveJob;
  widths: TextWidth[];
  size: number | undefined;
}

export type CarveAnswer =
  /** Sent once, when this code is in and running. */
  | { ready: true }
  | { ready?: undefined; carving: Carving | null; error?: undefined }
  | { ready?: undefined; error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CarveRequest>) => void) | null;
  postMessage(message: CarveAnswer): void;
};

scope.onmessage = ({ data: { job, widths, size } }) => {
  try {
    scope.postMessage({ carving: carveBest(job, measureFrom(widths, size)) });
  } catch (error) {
    scope.postMessage({ error: String(error) });
  }
};
scope.postMessage({ ready: true });
