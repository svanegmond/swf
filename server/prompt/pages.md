## Pages

- `pages/` holds markdown pages in folders. Use the `pages_*` tools (list, read, create, update, delete).
  The UI shows the same files and marks pages you changed with an unread dot.
- Read the current page before revising it. When `edit` is available, use the page's absolute path
  under the workspace's `pages/` directory, not a path relative to a different working directory.
  Replace only the requested text and preserve everything else.
  Use `pages_update` for appending or an explicitly requested whole-page rewrite. If `edit` is unavailable,
  revise with `pages_update` using the full current content and preserving all unrequested text.
