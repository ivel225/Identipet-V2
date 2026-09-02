/**
 * An inline script that runs while the browser parses the HTML.
 *
 * The only way to correct the DOM before the FIRST paint. `useLayoutEffect`
 * runs before paint but after hydration, which still leaves the gap between
 * the HTML arriving and React loading — on a slow connection the browser
 * paints the server's markup long before then.
 *
 * ## The type switch
 *
 * React warns in development whenever rendering produces a `<script>` tag,
 * because a script inserted by a DOM update never executes. That is true and
 * irrelevant here: this one has already run, during parsing, and must not run
 * again. Declaring it as `text/plain` on the client makes that explicit —
 * the browser ignores it, React stops warning, and `suppressHydrationWarning`
 * covers the type differing between the two renders.
 *
 * This is the pattern Next documents for exactly this problem; see
 * `node_modules/next/dist/docs/01-app/02-guides/preventing-flash-before-hydration.md`.
 *
 * ## The nonce is not optional
 *
 * `src/proxy.ts` sets a nonce-based `script-src` with no `unsafe-inline`, so
 * an unnonced inline script is refused outright and the page paints in the
 * wrong theme. Callers must pass the request's nonce, read back off the
 * `x-nonce` header that the proxy forwards.
 */
export function InlineScript({ html, nonce }: { html: string; nonce?: string }) {
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      nonce={nonce}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
