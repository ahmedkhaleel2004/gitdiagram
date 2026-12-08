"use client";

import { Skeleton } from "~/components/ui/skeleton";
import {
  BrowseCatalogControls,
  type BrowseCatalogControlsProps,
} from "~/components/browse-catalog-controls";
import styles from "./browse-catalog.module.css";

const browseSkeletonRows = Array.from({ length: 6 }, (_, index) => index);

export function BrowseCatalogLoadingState(props: BrowseCatalogControlsProps) {
  return (
    <div aria-busy="true" aria-live="polite">
      <BrowseCatalogControls {...props} />

      <div className={styles.count}>
        <Skeleton className={styles.skeletonWhen} />
      </div>

      <div className={`e6-pocket ${styles.tray}`}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th className="e6-kicker">Repository</th>
              <th className={`e6-kicker ${styles.num}`}>Stars</th>
              <th className="e6-kicker">Last Generated</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {browseSkeletonRows.map((row) => (
              <tr key={row} className={styles.row}>
                <td>
                  <div className={styles.nameCell}>
                    <span className="e6-led" aria-hidden="true" />
                    <Skeleton
                      className={styles.skeletonName}
                      style={{ width: `${[62, 48, 70, 40, 56, 66][row]}%` }}
                    />
                  </div>
                </td>
                <td className={styles.starsCell}>
                  <Skeleton className={styles.skeletonShort} />
                </td>
                <td>
                  <Skeleton className={styles.skeletonWhen} />
                </td>
                <td>
                  <div className={styles.actions}>
                    <Skeleton
                      className={`${styles.skeletonKey} ${styles.open}`}
                    />
                    <Skeleton
                      className={`${styles.skeletonKey} ${styles.github}`}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className={styles.pager}>
        <Skeleton className={styles.skeletonWhen} />
        <div className={styles.pageKeys}>
          <Skeleton className={`${styles.skeletonKey} ${styles.pageKey}`} />
          <Skeleton className={`${styles.skeletonKey} ${styles.pageKey}`} />
        </div>
      </div>
    </div>
  );
}
