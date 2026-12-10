import "server-only";

import {
  diagramChartHash,
  readStoredLayout,
} from "~/server/diagram-layout/store";
import { errorText, logEvent } from "~/server/log";
import { CARD_DIAGRAM_ROOM } from "~/server/og/cards";
import { prepareCardDiagram, type CardDiagram } from "~/server/og/card-diagram";

/**
 * A public repository's diagram as its share card draws it, from the
 * layout stored for its current diagram, or null (the reason logged): the
 * card then shows words only.
 */
export async function readCardDiagram(
  username: string,
  repo: string,
  chart: string,
): Promise<CardDiagram | null> {
  const repository = `${username}/${repo}`.toLowerCase();
  const miss = (reason: string) => {
    logEvent("info", "og.card_diagram_miss", { repository, reason });
    return null;
  };
  let record: Awaited<ReturnType<typeof readStoredLayout>>;
  try {
    record = await readStoredLayout(username, repo);
  } catch (error) {
    logEvent("warn", "og.card_diagram_read_failed", {
      repository,
      error: errorText(error),
    });
    return null;
  }
  if (!record) return miss("not laid out yet");
  if (record.chartHash !== diagramChartHash(chart))
    return miss("laid out for an older diagram");
  const prepared = prepareCardDiagram(record, chart, CARD_DIAGRAM_ROOM);
  if (!prepared.diagram) return miss(prepared.problem);
  return prepared.diagram;
}
