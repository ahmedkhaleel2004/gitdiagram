import { ActivityMark } from "~/components/generation/activity-mark";
import styles from "./player-skeleton.module.css";

/** Reserve the same space during both code loading and the stored-video lookup. */
export function PlayerSkeleton({ failed = false }: { failed?: boolean }) {
  return (
    <div
      className={styles.skeleton}
      role={failed ? "alert" : "status"}
      aria-busy={!failed}
    >
      {failed ? (
        "Couldn’t load the player. Reopen Video to retry."
      ) : (
        <>
          <ActivityMark /> Loading video
        </>
      )}
    </div>
  );
}
