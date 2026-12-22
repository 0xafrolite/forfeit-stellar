import Link from "next/link";
import ChallengeCards from "../components/ChallengeCards";
import OnchainProof from "../components/OnchainProof";
import { Avatar } from "../components/ui";

const HERO_CREW = [
  { name: "Adebajo", state: "🔥 5 · proof pending" },
  { name: "Sam", state: "🔥 5 · proof pending" },
  { name: "Presh", state: "🔥 5 · still in bed" },
  { name: "King", state: "✕ flaked day 3 · −20 XLM" },
];

export default function HomePage() {
  return (
    <>
      <section className="hero hero-grid">
        <div>
          <p className="eyebrow">Social accountability, staked on Stellar</p>
          <h1>
            Put money where <span className="accent">your mouth is.</span>
          </h1>
          <p className="lede">
            Stake XLM on a goal with your friends, 6am club, gym every day,
            post daily. Check in with proof, a referee confirms it, and the
            finishers split the pot. Flake, and you fund the pot.
          </p>
          <div className="hero-ctas">
            <Link href="/challenge/demo-6am-club?tour=1" className="btn btn-primary">
              ▶ 2-minute judge tour
            </Link>
            <Link href="/create" className="btn btn-secondary">
              Create a challenge
            </Link>
          </div>
          <p className="hero-note">
            No wallet, no real funds in the demo. The contract behind it has
            already run the full loop live on-chain -{" "}
            <a href="#proof">see the proof ↓</a>
          </p>
        </div>

        <div className="hero-pot card" aria-label="Demo pot preview: 80 XLM, day 6 of 7">
          <div className="hero-pot-head">
            <span className="pill pill-live">● Day 6 of 7 · demo</span>
            <span className="pill">Split mode</span>
          </div>
          <h2 className="hero-pot-title">Wake up at 6am for 7 days</h2>
          <div className="hero-pot-amount">
            <span className="stat-label">Pot in escrow</span>
            <div className="pot-figure">
              80.00 <span className="unit">XLM</span>
            </div>
            <div className="pot-bar" role="img" aria-label="3 of 4 friends still in">
              <span style={{ width: "75%" }} />
            </div>
            <p className="pot-caption">
              4 friends × 20 XLM · finishers split ≈26.67 XLM each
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
            Judge the pending proof →
          </Link>
        </div>
      </section>

      <section className="section" aria-labelledby="demo-heading">
        <h2 id="demo-heading">The demo pot is already cooking</h2>
        <p className="section-lede">
          Four friends, 20 XLM each, seven mornings. No wallet, no real funds -
          the whole loop runs in your browser so you can poke every button.
        </p>
        <ChallengeCards />
      </section>

      <section className="section" aria-labelledby="how-heading">
        <h2 id="how-heading">How it works</h2>
        <p className="section-lede">
          Willpower fails. Notifications get ignored. Losing money to your
          friends because you hit snooze? That works.
        </p>
        <div className="steps">
          <div className="step">
            <span className="step-num" aria-hidden="true">1</span>
            <h3>Create &amp; stake</h3>
            <p>
              Set the goal, stake, duration and referee. Everyone locks their
              stake into a Soroban escrow contract on Stellar before day one.
              Nobody holds the pot, not even the organiser.
            </p>
          </div>
          <div className="step">
            <span className="step-num" aria-hidden="true">2</span>
            <h3>Check in with proof</h3>
            <p>
              Post proof every day, a photo with the daily code. Only a
              SHA-256 hash of the proof goes on-chain, so it can&apos;t be
              backdated or reused.
            </p>
          </div>
          <div className="step">
            <span className="step-num" aria-hidden="true">3</span>
            <h3>Referee calls it</h3>
            <p>
              A referee the creator picks, disclosed to everyone before they
              join, confirms or rejects each check-in. They can judge proof,
              but they can never touch the funds.
            </p>
          </div>
          <div className="step">
            <span className="step-num" aria-hidden="true">4</span>
            <h3>Finishers get paid</h3>
            <p>
              Miss a day and you&apos;re failed; your stake stays in the pot.
              At the end, anyone can trigger settlement and the contract pays
              out by the rules agreed at creation.
            </p>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="modes-heading">
        <h2 id="modes-heading">Two ways to settle</h2>
        <p className="section-lede">
          Picked when the challenge is created, locked in the contract, same
          for everyone. No renegotiating after someone flakes.
        </p>
        <div className="two-col">
          <div className="card">
            <span className="mode-tag mode-split">Split mode</span>
            <h3>Finishers split the pot</h3>
            <p>
              Forfeited stakes go to the people who showed up. The spicier
              option, your friends literally profit when you sleep in.
            </p>
            <p className="example">
              4 friends × 20 XLM = 80 XLM pot. One sleeps in → the three
              finishers get ≈26.67 XLM each (exactly 26.6666666, with the
              0.0000002 XLM dust routed to charity so nothing strands in
              escrow).
            </p>
          </div>
          <div className="card">
            <span className="mode-tag mode-charity">Charity mode</span>
            <h3>Forfeits go to charity</h3>
            <p>
              Finishers get their own stake back; forfeited stakes go to a
              named charity address. Softer, and great for public or brand
              challenges. Either way, if nobody finishes, the whole pot goes
              to charity, the contract never keeps a stroop.
            </p>
            <p className="example">
              Same 80 XLM pot, one failure → finishers get 20 XLM back each,
              charity receives the forfeited 20 XLM.
            </p>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="stellar-heading">
        <h2 id="stellar-heading">Why Stellar</h2>
        <p className="section-lede">
          Small stakes only work if moving money is nearly free and instant.
          That&apos;s the whole game.
        </p>
        <div className="why-list">
          <div className="card">
            <h3>Tiny stakes, tiny fees</h3>
            <p>
              A 20 XLM stake with daily check-ins needs fees of fractions of a
              cent and settlement in seconds. Stellar does both.
            </p>
          </div>
          <div className="card">
            <h3>Escrow without a custodian</h3>
            <p>
              A Soroban contract holds the stakes and enforces the rules
              exactly as agreed. No admin key, no withdrawal function, no
              &ldquo;trust me, I&apos;ll pay out Friday&rdquo;.
            </p>
          </div>
          <div className="card">
            <h3>Proof you can inspect</h3>
            <p>
              Check-in hashes, failures and payouts are public transactions.
              Your streak becomes a verifiable record: <em>I do what I say.</em>
            </p>
          </div>
          <div className="card">
            <h3>Borderless friend groups</h3>
            <p>
              Friends in different countries join the same pot without card or
              PayPal friction. The MVP targets testnet XLM once the deploy lands
              (live proof today is on futurenet); production would stake USDC
              on Stellar so the amount doesn&apos;t drift.
            </p>
          </div>
        </div>
        <div className="hero-ctas" style={{ marginTop: "2rem" }}>
          <Link href="/challenge/demo-6am-club?tour=1" className="btn btn-primary">
            See it in action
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
