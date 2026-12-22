"use client";

// Plain error boundary for every route. A render crash or a stale
// code chunk after a deploy must show a friendly retry page, never a
// blank screen or the browser error page.

import { useEffect } from "react";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Never swallow a crash silently: message, digest and stack go
    // to the console so the exact fault is visible in devtools and
    // in any error reporting wired up later.
    console.error(
      "[forfeit] page crash:",
      error.message,
      error.digest ? `digest=${error.digest}` : "",
      error.stack ?? "",
    );
  }, [error]);

  return (
    <section className="hero">
      <p className="eyebrow">Something went wrong</p>
      <h1>This page could not load</h1>
      <p className="lede">
        Nothing was sent and no money moved. Reload the page and it
        should open normally. If it keeps happening, go back to the
        challenges list.
      </p>
      <div className="hero-ctas">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => window.location.reload()}
        >
          Reload this page
        </button>
        <button type="button" className="btn btn-ghost" onClick={reset}>
          Try again
        </button>
        <a href="/challenges" className="btn btn-ghost">
          See all challenges
        </a>
      </div>
    </section>
  );
}
