import { ActivityMark } from "./generation/activity-mark";
import styles from "./generation/workspace.module.css";

/** The repository page while it loads: the empty slab, waiting to be carved. */
export default function Loading() {
  return (
    <section className={styles.workspace} aria-label="Loading repository">
      <div className={`e6-slab ${styles.slab} ${styles.loadingSlab}`}>
        <div className={styles.loadingHead} aria-hidden="true">
          <span className={styles.loadingKicker} />
          <span className={styles.loadingTitle} />
        </div>
        <div className={styles.loadingBody} aria-hidden="true">
          <ActivityMark />
          <span>Opening the diagram</span>
        </div>
      </div>
      <span className="sr-only" role="status">
        Loading diagram
      </span>
    </section>
  );
}
