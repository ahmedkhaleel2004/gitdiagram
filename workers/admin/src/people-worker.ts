import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { People } from "./people";

const { secretsFile, stateDir, stars: initialStars } = workerData;
let stars: Record<string, number> = initialStars;
let starsAt: number = workerData.starsAt;
const people = new People(
  JSON.parse(readFileSync(secretsFile, "utf8")),
  stateDir,
  () => stars,
  publish,
  () => starsAt,
);
function publish() {
  parentPort!.postMessage(people.directory);
}
parentPort!.on(
  "message",
  (updated: { stars: Record<string, number>; starsAt: number }) => {
    stars = updated.stars;
    starsAt = updated.starsAt;
  },
);
publish();
people.start();
