import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { People } from "./people";

const { secretsFile, stateDir, stars: initialStars } = workerData;
let stars: Record<string, number> = initialStars;
const people = new People(
  JSON.parse(readFileSync(secretsFile, "utf8")),
  stateDir,
  () => stars,
  publish,
);
function publish() {
  parentPort!.postMessage(people.directory);
}
parentPort!.on("message", (updated: Record<string, number>) => {
  stars = updated;
});
publish();
people.start();
