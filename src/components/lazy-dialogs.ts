"use client";

import { readyLazy } from "~/components/ready-lazy";

// The key and private-repos dialogs: the header, a text page's words and the
// repository page all open them. Their code loads when first wanted, once.
export const loadApiKeyDialog = () =>
  import("./api-key-dialog").then((module) => module.ApiKeyDialog);
export const loadPrivateReposDialog = () =>
  import("./private-repos-dialog").then((module) => module.PrivateReposDialog);

export const ApiKeyDialog = readyLazy(loadApiKeyDialog, "ApiKeyDialog");
export const PrivateReposDialog = readyLazy(
  loadPrivateReposDialog,
  "PrivateReposDialog",
);
