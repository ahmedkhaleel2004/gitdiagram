export type CredentialKind = "openai_api_key" | "github_pat";

/** A pasted credential, or "github_app" for a "Continue with GitHub" sign-in. */
export type ClearableCredential = CredentialKind | "github_app";

export interface CredentialStatus {
  openaiApiKeyConfigured: boolean;
  githubPatConfigured: boolean;
  /** Signed in with "Continue with GitHub". Absent from older servers. */
  githubAppConnected?: boolean;
  githubLogin?: string | null;
}

type CredentialAction =
  | { action: "status" }
  | { action: "set"; credential: CredentialKind; value: string }
  | { action: "clear"; credential: ClearableCredential };

interface CredentialResponse {
  ok: true;
  credentials: CredentialStatus;
}

/** Also the names older versions saved them under in localStorage. */
const CREDENTIAL_KINDS = ["openai_api_key", "github_pat"] as const;
// Names older versions saved keys under (until 2026-03-28) and nothing reads
// any more. They are removed, not moved: the visitor may have saved a newer
// key since, or cleared it.
const ABANDONED_STORAGE_KEYS = ["openai_key", "openrouter_key"] as const;
const CREDENTIAL_MUTATION_LOCK = "gitdiagram-credential-mutation";

let legacyMigrationPromise: Promise<boolean> | undefined;

async function withOriginWideCredentialLock<T>(
  operation: () => Promise<T>,
): Promise<T> {
  let lockManager: LockManager | undefined;
  try {
    lockManager = navigator.locks;
  } catch {
    return operation();
  }

  if (!lockManager) {
    return operation();
  }

  let operationStarted = false;
  try {
    return await lockManager.request(
      CREDENTIAL_MUTATION_LOCK,
      { mode: "exclusive" },
      async () => {
        operationStarted = true;
        return operation();
      },
    );
  } catch (error) {
    if (operationStarted) {
      throw error;
    }
    return operation();
  }
}

async function runLegacyCredentialMigration(): Promise<boolean> {
  return withOriginWideCredentialLock(async () => {
    let storage: Storage;
    const pendingMigrations: Array<{
      credential: CredentialKind;
      value: string;
    }> = [];
    try {
      storage = window.localStorage;
      for (const key of ABANDONED_STORAGE_KEYS) storage.removeItem(key);
      for (const credential of CREDENTIAL_KINDS) {
        const value = storage.getItem(credential);
        if (value !== null) {
          pendingMigrations.push({ credential, value });
        }
      }
    } catch {
      return false;
    }

    const outcomes = await Promise.all(
      pendingMigrations.map(async ({ credential, value }) => {
        try {
          await performCredentialActionRaw({
            action: "set",
            credential,
            value,
          });
          storage.removeItem(credential);
          return true;
        } catch {
          return false;
        }
      }),
    );
    return outcomes.every(Boolean);
  });
}

export function migrateLegacyCredentialStorage(): Promise<boolean> {
  legacyMigrationPromise ??= runLegacyCredentialMigration();
  return legacyMigrationPromise;
}

export function resetLegacyCredentialMigrationForTests(): void {
  legacyMigrationPromise = undefined;
}

function isCredentialResponse(value: unknown): value is CredentialResponse {
  if (!value || typeof value !== "object") {
    return false;
  }

  const response = value as Partial<CredentialResponse>;
  return (
    response.ok === true &&
    typeof response.credentials?.openaiApiKeyConfigured === "boolean" &&
    typeof response.credentials.githubPatConfigured === "boolean"
  );
}

async function performCredentialActionRaw(
  action: CredentialAction,
): Promise<CredentialStatus> {
  const response = await fetch("/api/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(action),
  });

  if (!response.ok) {
    throw new Error("Credential settings are temporarily unavailable.");
  }

  const result: unknown = await response.json();
  if (!isCredentialResponse(result)) {
    throw new Error("Credential settings are temporarily unavailable.");
  }
  return result.credentials;
}

function removeLegacyCredentialStorage(credential: CredentialKind): void {
  try {
    window.localStorage.removeItem(credential);
  } catch {
    // The server mutation succeeded. A later app load can retry cleanup if
    // browser storage is temporarily unavailable.
  }
}

async function performExplicitCredentialMutation(
  action: Extract<CredentialAction, { credential: ClearableCredential }>,
): Promise<CredentialStatus> {
  await migrateLegacyCredentialStorage();
  return withOriginWideCredentialLock(async () => {
    const status = await performCredentialActionRaw(action);
    if (action.credential !== "github_app") {
      removeLegacyCredentialStorage(action.credential);
    }
    return status;
  });
}

export async function getCredentialStatus(): Promise<CredentialStatus> {
  await migrateLegacyCredentialStorage();
  return performCredentialActionRaw({ action: "status" });
}

export async function saveCredential(
  credential: CredentialKind,
  value: string,
): Promise<CredentialStatus> {
  return performExplicitCredentialMutation({
    action: "set",
    credential,
    value,
  });
}

export async function clearCredential(
  credential: ClearableCredential,
): Promise<CredentialStatus> {
  return performExplicitCredentialMutation({
    action: "clear",
    credential,
  });
}
