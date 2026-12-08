import styles from "~/components/explainer/explainer-video.module.css";

/** The watch page's own loading state; the repo one announces a diagram. */
export default function VideoLoading() {
  return (
    <section className={styles.watch} aria-label="Loading video">
      <span className="sr-only" role="status">
        Loading video
      </span>
      <div className={`e6-slab ${styles.watchSlab}`}>
        <div className={styles.watchInner}>
          <div className={styles.panel}>
            <div className={styles.shell}>
              <div className={`${styles.player} ${styles.skeleton}`} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
