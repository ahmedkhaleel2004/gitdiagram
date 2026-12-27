/**
 * The pages whose search box rewrites the address (`?q=`) with every letter.
 * There a search counts as a page view once it has rested, not per letter.
 */
export const TYPED_SEARCH_PATHS = ["/browse", "/videos"];

/**
 * How long it rests. Of the searches that follow another in one visit, about
 * nine in ten come within this: the next letter, not the next search.
 */
export const SEARCH_SETTLED_MS = 2_000;
