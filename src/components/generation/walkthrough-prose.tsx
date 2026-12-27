import {
  placeHref,
  walkthroughSections,
  type Walkthrough,
} from "~/features/diagram/walkthrough";
import { inlineText } from "./architecture-prose";
import styles from "./readout.module.css";

/**
 * The path through the code and where to start reading, after the overview:
 * every step with the places in the code that show it.
 */
export function WalkthroughProse({
  owner,
  repo,
  walkthrough,
}: {
  owner: string;
  repo: string;
  walkthrough: Walkthrough;
}) {
  return walkthroughSections(walkthrough).map((section) => (
    <div key={section.id} className={styles.walkthrough}>
      <h3 className={styles.heading}>{inlineText(section.title)}</h3>
      <ol className={styles.rows}>
        {section.claims.map((claim, index) => (
          <li key={index}>
            <span className={styles.rowName}>
              <span className={styles.step}>{index + 1}</span>
              {inlineText(claim.title)}
            </span>
            <span className={styles.rowText}>{inlineText(claim.text)}</span>
            <span className={styles.places}>
              {claim.at.map((place) => (
                <a
                  key={`${place.path}:${place.line}`}
                  className={styles.rowPath}
                  href={placeHref(owner, repo, walkthrough.commit, place)}
                  title={`${place.path}, line ${place.line}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {place.path.split("/").at(-1)}{" "}
                  <span className={styles.placeName}>{place.name}</span>
                </a>
              ))}
            </span>
          </li>
        ))}
      </ol>
    </div>
  ));
}
