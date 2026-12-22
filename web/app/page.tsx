import Link from "next/link";
import ChallengeCards, { ChallengePreview } from "../components/ChallengeCards";
import OnchainProof from "../components/OnchainProof";
import { Avatar } from "../components/ui";

const HERO_CREW = [
  { name: "Afrolite", state: "🔥 5 · proof pending" },
  { name: "Sam", state: "🔥 5 · proof pending" },
  { name: "Presh", state: "🔥 5 · still in bed" },
  { name: "King", state: "✕ flaked day 3 · −20 XLM" },
];

export default function HomePage() {
  return (
    <>
      <section className="hero hero-grid">
        <div>
          <p className="eyebrow">Put money on your goal</p>
          <h1>
            Beat yourself <span className="accent">to a challenge.</span>
          </h1>
          <p className="lede">
            Win your challenge, get your money back. Lose, and it goes to the
            other participants or the charity pool. Pick a challenge, put
            money in with friends, check in every day with proof, and finish
            to get paid.
          </p>
          <div className="hero-ctas">
            <Link href="/challenge/demo-6am-club?tour=1" className="btn btn-primary">
              ▶ Try the demo
            </Link>
            <Link href="/create" className="btn btn-secondary">
              Create a challenge
            </Link>
          </div>
          <p className="hero-note">
            Try it free with the demo challenge, no wallet needed. Or{" "}
            <Link href="/create?mode=live">create a live challenge on Stellar testnet</Link>{" "}
            with test money that has no real value.
          </p>
        </div>

        <div className="hero-pot card" aria-label="Example challenge: 80 XLM pot, day 6 of 7">
          <div className="hero-pot-head">
            <span className="pill pill-live">● Day 6 of 7</span>
            <span className="pill">Winners split the pot</span>
          </div>
          <h2 className="hero-pot-title">Wake up at 6am for 7 days</h2>
          <div className="hero-pot-amount">
            <span className="stat-label">Total pot</span>
            <div className="pot-figure">
              80.00 <span className="unit">XLM</span>
            </div>
            <div className="pot-bar" role="img" aria-label="3 of 4 friends still in">
              <span style={{ width: "75%" }} />
            </div>
            <p className="pot-caption">
              4 friends put in 20 XLM each. Winners get about 26.67 XLM each.
            </p>
          </div>
          <ul className="hero-crew">
            {HERO_CREW.map((m) => (
              <li key={m.name} className={m.state.startsWith("✕") ? "crew-out" : undefined}>
                <Avatar name={m.name} size="sm" dimmed={m.state.startsWith("✕")} />
                <strong>{m.name}</strong>
                <span>{m.state}</span>
              </li>
            ))}
          </ul>
          <Link href="/challenge/demo-6am-club?tour=1" className="btn btn-primary hero-pot-cta">
            See the challenge →
          </Link>
        </div>
      </section>

      <section className="section" aria-labelledby="demo-heading">
        <h2 id="demo-heading">See a challenge in action</h2>
        <p className="section-lede">
          Four friends each put in 20 XLM to wake up at 6am for 7 days. One
          already slept in. See what happens to their money.
        </p>
        <ChallengeCards />
      </section>

      <section className="section" aria-labelledby="challenges-heading">
        <h2 id="challenges-heading">Active and upcoming challenges</h2>
        <p className="section-lede">
          Challenges running now and starting soon. Joining closes when a
          challenge starts, so get in before day one.
        </p>
        <ChallengePreview />
      </section>

      <section className="section" aria-labelledby="how-heading">
        <h2 id="how-heading">How it works</h2>
        <p className="section-lede">
          It is simple. Your money is on the line, so you show up.
        </p>
        <div className="steps">
          <div className="step">
            <span className="step-num" aria-hidden="true">1</span>
            <h3>Pick a challenge and put money in</h3>
            <p>
              Choose your goal, how much everyone puts in, and how many days
              it runs. Everyone pays in before day one. Joining closes when
              the challenge starts. The money is held
              safely until the challenge ends. Nobody can take it early.
            </p>
          </div>
          <div className="step">
            <span className="step-num" aria-hidden="true">2</span>
            <h3>Check in every day</h3>
            <p>
              Post proof every day, like a photo or video showing you did it.
              Miss a day and you are out.
            </p>
          </div>
          <div className="step">
            <span className="step-num" aria-hidden="true">3</span>
            <h3>A referee checks your proof</h3>
            <p>
              The person who creates the challenge picks a referee, and
              everyone sees who it is before joining. In a live challenge
              the referee is a wallet address, so only that wallet can say
              yes or no to proof. They can never touch the money.
            </p>
          </div>
          <div className="step">
            <span className="step-num" aria-hidden="true">4</span>
            <h3>Winners get paid</h3>
            <p>
              Finish the challenge and you get your money back, plus a share
              of what the losers put in. Fail, and your money goes to the
              winners or to the charity pool. You choose which when you
              create it.
            </p>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="modes-heading">
        <h2 id="modes-heading">Where does the money go?</h2>
        <p className="section-lede">
          You pick one when you create the challenge. The rules are fixed
          before anyone pays in, so nobody can change them later.
        </p>
        <div className="two-col">
          <div className="card">
            <span className="mode-tag mode-split">Option 1</span>
            <h3>Winners split the pot</h3>
            <p>
              Everyone who finishes shares the whole pot, including the money
              from people who gave up. Your friends profit when you sleep in.
            </p>
            <p className="example">
              Example: 4 friends put in 20 XLM each, so the pot is 80 XLM.
              One person fails. The 3 winners get about 26.67 XLM each.
            </p>
          </div>
          <div className="card">
            <span className="mode-tag mode-charity">Option 2</span>
            <h3>Losers pay charity</h3>
            <p>
              Winners get their own money back. The money from people who
              failed goes to the Forfeit charity pool, one public wallet
              anyone can track. If nobody finishes, the whole pot goes to
              the charity pool.
            </p>
            <p className="example">
              Example: same 80 XLM pot, one person fails. The 3 winners get
              their 20 XLM back each, and the charity pool receives the other 20 XLM.
            </p>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="stellar-heading">
        <h2 id="stellar-heading">Why it works</h2>
        <p className="section-lede">
          Promises are easy to break. Losing money to your friends is not.
        </p>
        <div className="why-list">
          <div className="card">
            <h3>Small amounts, real pressure</h3>
            <p>
              You do not need to risk much. Even a small amount hurts enough
              to get you out of bed, into the gym, or posting every day.
            </p>
          </div>
          <div className="card">
            <h3>Nobody holds your money</h3>
            <p>
              The money is held safely by the app, not by a friend. Payouts
              follow the rules you agreed at the start. No chasing anyone to
              pay you back.
            </p>
          </div>
          <div className="card">
            <h3>Your record speaks for you</h3>
            <p>
              Every challenge you finish builds your reputation. Over time
              your record shows one thing: <em>I do what I say.</em>
            </p>
          </div>
          <div className="card">
            <h3>Play with friends anywhere</h3>
            <p>
              Friends in different countries can join the same challenge and
              pay in within seconds, powered by the Stellar network.
            </p>
          </div>
        </div>
        <div className="hero-ctas u-mt-8">
          <Link href="/challenge/demo-6am-club?tour=1" className="btn btn-primary">
            Try the demo
          </Link>
          <Link href="/create" className="btn btn-ghost">
            Start your own challenge
          </Link>
          <Link href="/profile" className="btn btn-ghost">
            Reputation board
          </Link>
        </div>
      </section>

      <OnchainProof />
    </>
  );
}
