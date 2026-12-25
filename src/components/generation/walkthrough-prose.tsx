import {
  placeHref,
  walkthroughSections,
  type Walkthrough,
} from "~/features/diagram/walkthrough";
import { inlineText } from "./architecture-prose";
import { ExpandableProse } from "./expandable-prose";
import styles from "./readout.module.css";

/**
 * The longer explanation in the readout, in its own type and rows: every
 * claim with the places in the code that show it. A phone starts with the
 * opening (without one, the first section), as it does with a long overview.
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
  return (
    <ExpandableProse hasMore>
      {walkthrough.opening && <p>{inlineText(walkthrough.opening)}</p>}
      {walkthroughSections(walkthrough).map((section, position) => {
        const List = section.ordered ? "ol" : "ul";
        return (
          <div
            key={section.id}
            className={
              position || walkthrough.opening ? styles.more : undefined
            }
          >
            <h3 className={styles.heading}>{inlineText(section.title)}</h3>
            <List className={styles.rows}>
              {section.claims.map((claim, index) => (
                <li key={index}>
                  <span className={styles.rowName}>
                    {section.ordered && (
                      <span className={styles.step}>{index + 1}</span>
                    )}
                    {inlineText(claim.title)}
                  </span>
                  <span className={styles.rowText}>
                    {inlineText(claim.text)}
                  </span>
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
            </List>
          </div>
        );
      })}
    </ExpandableProse>
  );
}
