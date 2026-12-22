#![no_std]
//! Forfeit: social accountability staking escrow.
//!
//! Friends stake the contract asset (testnet XLM via its Stellar Asset
//! Contract for the MVP) into this contract on a goal. Each period a
//! participant submits a proof hash; a creator-chosen referee (disclosed
//! before anyone joins) confirms or rejects it. Participants who can no
//! longer reach the required number of confirmed check-ins, counting
//! check-ins still pending referee review, can be marked failed by
//! anyone. After the end time anyone can settle, except that settlement
//! waits for the referee review grace period while any check-in is
//! still pending, so nobody can front-run the referee at the end time
//! and turn an on-time proof into a failure. Finishers split the pot
//! (Split mode) or get their stake back with forfeits going to charity
//! (Charity mode). If nobody finishes, the whole pot goes to charity.
//!
//! Asset policy: the staking asset is fixed once by the owner in the
//! constructor and cannot be chosen per challenge. A per-challenge
//! asset parameter would let a creator point a challenge at a fake or
//! fee-on-transfer token; because every challenge shares this
//! contract's token balance, an under-collateralised pot could then be
//! paid out of other challenges' stakes. The deployer must set a plain
//! Stellar Asset Contract with no transfer fee, freeze or clawback
//! (native XLM SAC for the MVP). Moving to another asset means a new
//! deployment, never a silent switch under live challenges.
//!
//! Charity policy: the charity pool is the project's own public wallet.
//! It is fixed at contract level by the owner at deploy time and can only
//! be changed by the owner (set_charity_wallet, which emits an event so
//! every change is tracked on-chain). Challenge creators, participants
//! and referees can never choose the charity wallet. Note the trust this
//! implies: the owner can rotate the wallet at any time, including
//! mid-challenge, so charity-designated funds (forfeits in Charity
//! mode, split dust, and the whole pot if nobody finishes) ultimately
//! go wherever the owner points the wallet at settlement time. The
//! rotation is public and event-tracked, and finisher payouts are not
//! affected, but participants must trust the owner for the charity
//! portion.
//!
//! There is deliberately NO upgrade path and NO withdrawal function:
//! funds only ever move by the rules fixed at creation, and the single
//! owner power is setting the public charity pool wallet. Tokens sent
//! directly to this contract outside join() are not credited to any
//! challenge and cannot be recovered; payouts are capped by each
//! challenge's own pot accounting, so a donation can never be paid out
//! to, or taken from, another challenge.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, String, Vec,
};

#[cfg(test)]
mod test;

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------
// Bounds exist so every challenge stays settleable in a single
// transaction (settlement and cancellation loop over participants) and
// so storage entries can be kept alive for the whole challenge life
// within the network maximum entry TTL (about 180 days).

/// Maximum participants per challenge. Settlement loops over every
/// participant and pays every finisher in one transaction; an unbounded
/// cap could make a challenge impossible to settle within Soroban
/// resource limits and lock the pot.
pub const MAX_PARTICIPANTS: u32 = 50;
/// Maximum number of check-in periods per challenge.
pub const MAX_NUM_PERIODS: u32 = 366;
/// Maximum challenge duration (period_secs * num_periods), 90 days.
pub const MAX_DURATION_SECS: u64 = 90 * 24 * 60 * 60;
/// A challenge may start at most 30 days after creation, so stakes
/// cannot be locked far into the future before a challenge even begins.
pub const MAX_START_DELAY_SECS: u64 = 30 * 24 * 60 * 60;
/// After end_time, settlement waits this long while any check-in is
/// still pending referee review. If the referee never reviews, the
/// pending check-ins count as unconfirmed once the grace period ends,
/// so funds are never locked by a missing referee.
pub const REVIEW_GRACE_SECS: u64 = 3 * 24 * 60 * 60;
/// Maximum title length in bytes (storage rent and spam bound).
pub const MAX_TITLE_LEN: u32 = 128;

// Storage TTL: entries are extended to cover the remaining challenge
// life plus the review grace period plus this buffer, so state cannot
// be archived mid-challenge. At about 5 seconds per ledger the longest
// possible need is 30 + 90 + 3 + 14 = 137 days, below the network
// maximum entry TTL of about 180 days. If nobody settles within the
// buffer after the grace period, entries can still be restored
// permissionlessly; archiving never destroys persistent state.
const TTL_BUFFER_LEDGERS: u64 = 14 * 17_280;
const SECS_PER_LEDGER: u64 = 5;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SettlementMode {
    Split = 0,
    Charity = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Open = 0,
    Settled = 1,
    Cancelled = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Challenge {
    pub id: u64,
    pub creator: Address,
    pub referee: Address,
    pub title: String,
    pub stake: i128,
    /// Snapshot of the contract-level asset fixed in the constructor.
    /// Kept on the challenge so readers do not need a second call.
    pub asset: Address,
    pub start_time: u64,
    /// Computed at creation: start_time + period_secs * num_periods.
    pub end_time: u64,
    pub period_secs: u64,
    pub num_periods: u32,
    pub required_checkins: u32,
    pub max_participants: u32,
    pub mode: SettlementMode,
    pub status: Status,
    pub pot: i128,
    pub participant_count: u32,
    /// Check-ins submitted but not yet confirmed or rejected. While
    /// this is non-zero, settlement waits for the review grace period.
    pub pending_checkins: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Participant {
    pub address: Address,
    pub confirmed_checkins: u32,
    /// Submitted check-ins awaiting referee review. Counted as
    /// potentially confirmable by mark_failed, so a slow referee can
    /// never cause an irreversible failure marking.
    pub pending_checkins: u32,
    pub failed: bool,
    pub joined: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CheckinStatus {
    Pending = 0,
    Confirmed = 1,
    Rejected = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Checkin {
    pub proof_hash: BytesN<32>,
    pub status: CheckinStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Owner,
    CharityWallet,
    Asset,
    NextId,
    Challenge(u64),
    Participant(u64, Address),
    Participants(u64),
    Checkin(u64, Address, u32),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidParams = 1,
    ChallengeNotFound = 2,
    NotOpen = 3,
    AlreadyJoined = 4,
    ChallengeFull = 5,
    RefereeCannotJoin = 6,
    JoiningClosed = 7,
    NotParticipant = 8,
    ParticipantFailed = 9,
    OutsideChallengeWindow = 10,
    CheckinAlreadyExists = 11,
    CheckinNotFound = 12,
    CheckinNotPending = 13,
    CannotMarkFailedYet = 14,
    AlreadyFailed = 15,
    SettlementTooEarly = 16,
    CancelTooLate = 17,
    InvalidPeriod = 18,
    Overflow = 19,
    LeaveTooLate = 20,
}

// ---------------------------------------------------------------------------
// Events (#[contractevent]; challenge_id is an indexed topic)
// ---------------------------------------------------------------------------

#[contractevent]
pub struct Initialized {
    pub owner: Address,
    pub charity_wallet: Address,
    pub asset: Address,
}

#[contractevent]
pub struct CharityWalletSet {
    pub owner: Address,
    pub old_wallet: Address,
    pub new_wallet: Address,
}

#[contractevent]
pub struct Created {
    #[topic]
    pub challenge_id: u64,
    pub creator: Address,
    pub referee: Address,
    pub stake: i128,
    pub start_time: u64,
    pub end_time: u64,
}

#[contractevent]
pub struct Joined {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub stake: i128,
}

#[contractevent]
pub struct Left {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub stake: i128,
}

#[contractevent]
pub struct CheckinSubmitted {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub period: u32,
    pub proof_hash: BytesN<32>,
}

#[contractevent]
pub struct CheckinConfirmed {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub period: u32,
    pub confirmed_checkins: u32,
}

#[contractevent]
pub struct CheckinRejected {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub period: u32,
}

#[contractevent]
pub struct ParticipantFailed {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
}

#[contractevent]
pub struct Settled {
    #[topic]
    pub challenge_id: u64,
    pub finisher_count: u32,
    pub per_finisher: i128,
    pub to_charity: i128,
}

#[contractevent]
pub struct Cancelled {
    #[topic]
    pub challenge_id: u64,
    pub refunded_count: u32,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Ledgers of TTL needed from now until the challenge is settled:
/// time to end_time plus the review grace period, plus a buffer for
/// settlement delay. Capped at the network maximum entry TTL.
fn ttl_extend_to(env: &Env, end_time: u64) -> u32 {
    let now = env.ledger().timestamp();
    let secs = end_time
        .saturating_add(REVIEW_GRACE_SECS)
        .saturating_sub(now);
    let ledgers = secs / SECS_PER_LEDGER + TTL_BUFFER_LEDGERS;
    let capped = core::cmp::min(ledgers, env.storage().max_ttl() as u64);
    capped as u32
}

fn bump_instance(env: &Env, extend_to: u32) {
    // Threshold equal to extend_to: top up on every write so the
    // instance (and code entry) always covers the challenge life.
    // Extending never shortens a TTL, so this is a no-op when the
    // entry already lives longer.
    env.storage().instance().extend_ttl(extend_to, extend_to);
}

fn load_challenge(env: &Env, id: u64) -> Result<Challenge, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Challenge(id))
        .ok_or(Error::ChallengeNotFound)
}

fn save_challenge(env: &Env, challenge: &Challenge) {
    let key = DataKey::Challenge(challenge.id);
    env.storage().persistent().set(&key, challenge);
    let extend_to = ttl_extend_to(env, challenge.end_time);
    env.storage()
        .persistent()
        .extend_ttl(&key, extend_to, extend_to);
}

/// Extend the challenge, participant-list and instance entries without
/// rewriting their values. Called by every mutating entry point so a
/// challenge that is only touched by check-ins and reviews (which do
/// not rewrite the challenge entry) cannot be archived mid-challenge.
fn bump_challenge_ttls(env: &Env, challenge: &Challenge) {
    let extend_to = ttl_extend_to(env, challenge.end_time);
    let key = DataKey::Challenge(challenge.id);
    env.storage()
        .persistent()
        .extend_ttl(&key, extend_to, extend_to);
    let key = DataKey::Participants(challenge.id);
    env.storage()
        .persistent()
        .extend_ttl(&key, extend_to, extend_to);
    bump_instance(env, extend_to);
}

fn load_participant(env: &Env, id: u64, addr: &Address) -> Option<Participant> {
    env.storage()
        .persistent()
        .get(&DataKey::Participant(id, addr.clone()))
}

fn save_participant(env: &Env, challenge: &Challenge, participant: &Participant) {
    let key = DataKey::Participant(challenge.id, participant.address.clone());
    env.storage().persistent().set(&key, participant);
    let extend_to = ttl_extend_to(env, challenge.end_time);
    env.storage()
        .persistent()
        .extend_ttl(&key, extend_to, extend_to);
}

fn load_participants(env: &Env, id: u64) -> Vec<Address> {
    env.storage()
        .persistent()
        .get(&DataKey::Participants(id))
        .unwrap_or_else(|| Vec::new(env))
}

fn save_participants(env: &Env, challenge: &Challenge, participants: &Vec<Address>) {
    let key = DataKey::Participants(challenge.id);
    env.storage().persistent().set(&key, participants);
    let extend_to = ttl_extend_to(env, challenge.end_time);
    env.storage()
        .persistent()
        .extend_ttl(&key, extend_to, extend_to);
}

fn save_checkin(
    env: &Env,
    challenge: &Challenge,
    addr: &Address,
    period: u32,
    checkin: &Checkin,
) {
    let key = DataKey::Checkin(challenge.id, addr.clone(), period);
    env.storage().persistent().set(&key, checkin);
    let extend_to = ttl_extend_to(env, challenge.end_time);
    env.storage()
        .persistent()
        .extend_ttl(&key, extend_to, extend_to);
}

fn transfer(env: &Env, asset: &Address, from: &Address, to: &Address, amount: i128) {
    if amount > 0 {
        token::Client::new(env, asset).transfer(from, to, &amount);
    }
}

fn load_owner(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Owner)
        .expect("contract not initialized")
}

fn load_charity_wallet(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::CharityWallet)
        .expect("contract not initialized")
}

fn load_asset(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Asset)
        .expect("contract not initialized")
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct ForfeitContract;

#[contractimpl]
impl ForfeitContract {
    /// Deploy-time initialization. `owner` is the project owner (the only
    /// address that can ever set the charity pool wallet),
    /// `charity_wallet` is the project's public charity pool wallet and
    /// `asset` is the staking asset contract, fixed for the life of this
    /// deployment. The asset must be a plain Stellar Asset Contract
    /// (native XLM SAC for the MVP): a token with transfer fees, freeze
    /// or clawback can break pot accounting or block settlement.
    pub fn __constructor(env: Env, owner: Address, charity_wallet: Address, asset: Address) {
        let contract = env.current_contract_address();
        assert!(owner != contract, "owner cannot be the contract itself");
        assert!(
            charity_wallet != contract && charity_wallet != asset,
            "charity wallet cannot be the contract or the asset"
        );
        assert!(
            asset != contract && asset != owner,
            "asset cannot be the contract or the owner"
        );
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage()
            .instance()
            .set(&DataKey::CharityWallet, &charity_wallet);
        env.storage().instance().set(&DataKey::Asset, &asset);
        bump_instance(&env, env.storage().max_ttl());
        Initialized { owner, charity_wallet, asset }.publish(&env);
    }

    /// Owner-only: set or rotate the public charity pool wallet. Emits
    /// CharityWalletSet so the change is tracked on-chain. Creators,
    /// participants and referees cannot call this successfully because it
    /// requires the owner's authorization. The new wallet cannot be this
    /// contract (charity funds would be trapped in the pooled balance)
    /// or the asset contract.
    pub fn set_charity_wallet(env: Env, new_wallet: Address) -> Result<(), Error> {
        let owner = load_owner(&env);
        owner.require_auth();
        if new_wallet == env.current_contract_address() || new_wallet == load_asset(&env) {
            return Err(Error::InvalidParams);
        }
        let old_wallet = load_charity_wallet(&env);
        env.storage()
            .instance()
            .set(&DataKey::CharityWallet, &new_wallet);
        bump_instance(&env, env.storage().max_ttl());
        CharityWalletSet { owner, old_wallet, new_wallet }.publish(&env);
        Ok(())
    }

    pub fn get_owner(env: Env) -> Address {
        load_owner(&env)
    }

    pub fn get_charity_wallet(env: Env) -> Address {
        load_charity_wallet(&env)
    }

    pub fn get_asset(env: Env) -> Address {
        load_asset(&env)
    }

    /// Create a challenge. Returns its id (starting at 1). Note there is
    /// deliberately no charity parameter and no asset parameter: charity
    /// payouts always go to the project charity pool wallet set by the
    /// owner, and stakes are always in the contract asset fixed at
    /// deploy time.
    ///
    /// The referee may be the creator (in which case the creator cannot
    /// also join, because the referee may never join). The referee
    /// cannot be this contract or the asset contract, since neither can
    /// ever authorise a review and check-ins would never be confirmed.
    #[allow(clippy::too_many_arguments)]
    pub fn create_challenge(
        env: Env,
        creator: Address,
        referee: Address,
        title: String,
        stake: i128,
        start_time: u64,
        period_secs: u64,
        num_periods: u32,
        required_checkins: u32,
        max_participants: u32,
        mode: SettlementMode,
    ) -> Result<u64, Error> {
        creator.require_auth();

        let asset = load_asset(&env);
        let contract = env.current_contract_address();
        let now = env.ledger().timestamp();
        if stake <= 0
            || title.is_empty()
            || title.len() > MAX_TITLE_LEN
            || period_secs == 0
            || num_periods == 0
            || num_periods > MAX_NUM_PERIODS
            || required_checkins == 0
            || required_checkins > num_periods
            || max_participants < 2
            || max_participants > MAX_PARTICIPANTS
            || start_time <= now
            || start_time > now.saturating_add(MAX_START_DELAY_SECS)
            || referee == contract
            || referee == asset
            || creator == contract
            || creator == asset
            // The pot can never overflow: stake * max_participants
            // must fit in i128.
            || stake.checked_mul(max_participants as i128).is_none()
        {
            return Err(Error::InvalidParams);
        }
        let duration = period_secs
            .checked_mul(num_periods as u64)
            .ok_or(Error::InvalidParams)?;
        if duration > MAX_DURATION_SECS {
            return Err(Error::InvalidParams);
        }
        let end_time = start_time
            .checked_add(duration)
            .ok_or(Error::InvalidParams)?;

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1);
        let next_id = id.checked_add(1).ok_or(Error::Overflow)?;
        env.storage().instance().set(&DataKey::NextId, &next_id);

        let challenge = Challenge {
            id,
            creator: creator.clone(),
            referee: referee.clone(),
            title,
            stake,
            asset,
            start_time,
            end_time,
            period_secs,
            num_periods,
            required_checkins,
            max_participants,
            mode,
            status: Status::Open,
            pot: 0,
            participant_count: 0,
            pending_checkins: 0,
        };
        save_challenge(&env, &challenge);
        save_participants(&env, &challenge, &Vec::new(&env));
        bump_instance(&env, ttl_extend_to(&env, end_time));

        Created { challenge_id: id, creator, referee, stake, start_time, end_time }
            .publish(&env);
        Ok(id)
    }

    /// Join by staking. Only before start_time; the referee may not join
    /// (they must never confirm their own proof). The creator may join
    /// provided they are not the referee.
    pub fn join(env: Env, challenge_id: u64, participant: Address) -> Result<(), Error> {
        participant.require_auth();
        let mut challenge = load_challenge(&env, challenge_id)?;

        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() >= challenge.start_time {
            return Err(Error::JoiningClosed);
        }
        if participant == challenge.referee {
            return Err(Error::RefereeCannotJoin);
        }
        if participant == env.current_contract_address() || participant == challenge.asset {
            return Err(Error::InvalidParams);
        }
        if load_participant(&env, challenge_id, &participant).is_some() {
            return Err(Error::AlreadyJoined);
        }
        if challenge.participant_count >= challenge.max_participants {
            return Err(Error::ChallengeFull);
        }

        let stake = challenge.stake;
        let asset = challenge.asset.clone();
        let contract = env.current_contract_address();

        // Defence in depth against a misconfigured asset: the pot is
        // only credited if the contract balance actually rises by the
        // full stake. A fee-on-transfer token would otherwise leave
        // the pot under-collateralised and settlement would pay the
        // shortfall out of other challenges sharing the balance.
        let token_client = token::Client::new(&env, &asset);
        let balance_before = token_client.balance(&contract);

        // Effects before interaction; a failed transfer reverts
        // everything, including the balance check below.
        save_participant(
            &env,
            &challenge,
            &Participant {
                address: participant.clone(),
                confirmed_checkins: 0,
                pending_checkins: 0,
                failed: false,
                joined: true,
            },
        );
        let mut participants = load_participants(&env, challenge_id);
        participants.push_back(participant.clone());
        save_participants(&env, &challenge, &participants);

        challenge.pot = challenge.pot.checked_add(stake).ok_or(Error::Overflow)?;
        challenge.participant_count += 1;
        save_challenge(&env, &challenge);
        bump_instance(&env, ttl_extend_to(&env, challenge.end_time));

        transfer(&env, &asset, &participant, &contract, stake);

        let received = token_client
            .balance(&contract)
            .checked_sub(balance_before)
            .ok_or(Error::Overflow)?;
        if received != stake {
            return Err(Error::InvalidParams);
        }

        Joined { challenge_id, participant, stake }.publish(&env);
        Ok(())
    }

    /// Leave before start_time and get the full stake back. This is the
    /// participant escape hatch if a challenge is not filling up or the
    /// creator disappears before the start: stakes are never hostage to
    /// the creator cancelling. Leaving is impossible once the challenge
    /// has started. A participant who left may join again before start.
    pub fn leave(env: Env, challenge_id: u64, participant: Address) -> Result<(), Error> {
        participant.require_auth();
        let mut challenge = load_challenge(&env, challenge_id)?;

        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() >= challenge.start_time {
            return Err(Error::LeaveTooLate);
        }
        if load_participant(&env, challenge_id, &participant).is_none() {
            return Err(Error::NotParticipant);
        }

        // Effects before interaction; a failed refund reverts all.
        let mut participants = load_participants(&env, challenge_id);
        if let Some(index) = participants.first_index_of(&participant) {
            participants.remove(index);
        }
        save_participants(&env, &challenge, &participants);
        env.storage()
            .persistent()
            .remove(&DataKey::Participant(challenge_id, participant.clone()));

        challenge.pot = challenge
            .pot
            .checked_sub(challenge.stake)
            .ok_or(Error::Overflow)?;
        challenge.participant_count = challenge
            .participant_count
            .checked_sub(1)
            .ok_or(Error::Overflow)?;
        let stake = challenge.stake;
        let asset = challenge.asset.clone();
        save_challenge(&env, &challenge);
        bump_instance(&env, ttl_extend_to(&env, challenge.end_time));

        transfer(
            &env,
            &asset,
            &env.current_contract_address(),
            &participant,
            stake,
        );

        Left { challenge_id, participant, stake }.publish(&env);
        Ok(())
    }

    /// Submit a proof hash for the current period. Returns the period index.
    /// Resubmission is allowed only after the referee rejected the period.
    pub fn submit_checkin(
        env: Env,
        challenge_id: u64,
        participant: Address,
        proof_hash: BytesN<32>,
    ) -> Result<u32, Error> {
        participant.require_auth();
        let mut challenge = load_challenge(&env, challenge_id)?;

        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        let mut p = load_participant(&env, challenge_id, &participant)
            .ok_or(Error::NotParticipant)?;
        if p.failed {
            return Err(Error::ParticipantFailed);
        }
        let now = env.ledger().timestamp();
        if now < challenge.start_time || now >= challenge.end_time {
            return Err(Error::OutsideChallengeWindow);
        }
        let period = ((now - challenge.start_time) / challenge.period_secs) as u32;

        if let Some(existing) = env
            .storage()
            .persistent()
            .get::<DataKey, Checkin>(&DataKey::Checkin(
                challenge_id,
                participant.clone(),
                period,
            ))
        {
            if existing.status != CheckinStatus::Rejected {
                return Err(Error::CheckinAlreadyExists);
            }
        }

        save_checkin(
            &env,
            &challenge,
            &participant,
            period,
            &Checkin {
                proof_hash: proof_hash.clone(),
                status: CheckinStatus::Pending,
            },
        );
        p.pending_checkins = p.pending_checkins.checked_add(1).ok_or(Error::Overflow)?;
        save_participant(&env, &challenge, &p);
        challenge.pending_checkins = challenge
            .pending_checkins
            .checked_add(1)
            .ok_or(Error::Overflow)?;
        save_challenge(&env, &challenge);
        bump_challenge_ttls(&env, &challenge);
        CheckinSubmitted { challenge_id, participant, period, proof_hash }.publish(&env);
        Ok(period)
    }

    /// Referee-only: confirm a pending check-in.
    pub fn confirm_checkin(
        env: Env,
        challenge_id: u64,
        participant: Address,
        period: u32,
    ) -> Result<(), Error> {
        let challenge = load_challenge(&env, challenge_id)?;
        challenge.referee.require_auth();
        Self::review_checkin(&env, challenge, &participant, period, true)
    }

    /// Referee-only: reject a pending check-in (participant may resubmit
    /// within the same period).
    pub fn reject_checkin(
        env: Env,
        challenge_id: u64,
        participant: Address,
        period: u32,
    ) -> Result<(), Error> {
        let challenge = load_challenge(&env, challenge_id)?;
        challenge.referee.require_auth();
        Self::review_checkin(&env, challenge, &participant, period, false)
    }

    fn review_checkin(
        env: &Env,
        mut challenge: Challenge,
        participant: &Address,
        period: u32,
        confirm: bool,
    ) -> Result<(), Error> {
        // Confirming/rejecting after end_time but before settlement is
        // allowed: the referee may need to review the final period.
        // Settlement cannot front-run this while check-ins are pending
        // (see the review grace period in settle).
        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if period >= challenge.num_periods {
            return Err(Error::InvalidPeriod);
        }
        let mut checkin: Checkin = env
            .storage()
            .persistent()
            .get(&DataKey::Checkin(
                challenge.id,
                participant.clone(),
                period,
            ))
            .ok_or(Error::CheckinNotFound)?;
        if checkin.status != CheckinStatus::Pending {
            return Err(Error::CheckinNotPending);
        }
        // Load the participant before mutating anything. A check-in can
        // only exist for a joined participant, but fail cleanly rather
        // than half-applying a review if state ever disagrees.
        let mut p =
            load_participant(env, challenge.id, participant).ok_or(Error::NotParticipant)?;

        checkin.status = if confirm {
            CheckinStatus::Confirmed
        } else {
            CheckinStatus::Rejected
        };
        save_checkin(env, &challenge, participant, period, &checkin);

        p.pending_checkins = p.pending_checkins.saturating_sub(1);
        if confirm {
            p.confirmed_checkins = p
                .confirmed_checkins
                .checked_add(1)
                .ok_or(Error::Overflow)?;
        }
        save_participant(env, &challenge, &p);

        challenge.pending_checkins = challenge.pending_checkins.saturating_sub(1);
        save_challenge(env, &challenge);
        bump_challenge_ttls(env, &challenge);

        if confirm {
            CheckinConfirmed {
                challenge_id: challenge.id,
                participant: participant.clone(),
                period,
                confirmed_checkins: p.confirmed_checkins,
            }
            .publish(env);
        } else {
            CheckinRejected {
                challenge_id: challenge.id,
                participant: participant.clone(),
                period,
            }
            .publish(env);
        }
        Ok(())
    }

    /// Permissionless: mark a participant failed once it is mathematically
    /// impossible for them to reach `required_checkins`, i.e.
    /// confirmed + pending + remaining_periods < required_checkins,
    /// where elapsed periods are fully-ended periods. Pending check-ins
    /// count as potentially confirmable, so a slow referee can never
    /// make an on-time participant irreversibly failed. The remaining
    /// term may double-count the current period (if its check-in is
    /// already pending or confirmed), which only ever delays a failure
    /// marking, never causes a false one. Also covers now >= end_time
    /// with confirmed + pending < required.
    pub fn mark_failed(env: Env, challenge_id: u64, participant: Address) -> Result<(), Error> {
        let challenge = load_challenge(&env, challenge_id)?;
        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        let mut p =
            load_participant(&env, challenge_id, &participant).ok_or(Error::NotParticipant)?;
        if p.failed {
            return Err(Error::AlreadyFailed);
        }

        let now = env.ledger().timestamp();
        let elapsed: u32 = if now <= challenge.start_time {
            0
        } else {
            let e = (now - challenge.start_time) / challenge.period_secs;
            core::cmp::min(e, challenge.num_periods as u64) as u32
        };
        let remaining = challenge.num_periods - elapsed;
        let reachable = p
            .confirmed_checkins
            .saturating_add(p.pending_checkins)
            .saturating_add(remaining);
        let impossible = reachable < challenge.required_checkins;
        let finished_short = now >= challenge.end_time
            && p.confirmed_checkins.saturating_add(p.pending_checkins)
                < challenge.required_checkins;
        if !impossible && !finished_short {
            return Err(Error::CannotMarkFailedYet);
        }

        p.failed = true;
        save_participant(&env, &challenge, &p);
        bump_challenge_ttls(&env, &challenge);
        ParticipantFailed { challenge_id, participant }.publish(&env);
        Ok(())
    }

    /// Permissionless settlement after end_time. Idempotent: settling an
    /// already-settled challenge succeeds without paying again.
    ///
    /// While any check-in is still pending referee review, settlement
    /// additionally waits until end_time + REVIEW_GRACE_SECS, so a
    /// third party cannot settle in the first ledger after the end and
    /// turn on-time but unreviewed proof into a failure. Once the
    /// referee has reviewed everything, settlement is immediate. If
    /// the referee never reviews, pending check-ins count as
    /// unconfirmed after the grace period and funds still move.
    ///
    /// Split mode: finishers share the pot equally, dust to charity.
    /// Charity mode: finishers get their stake back, the rest to charity.
    /// No finishers: the entire pot goes to charity.
    /// In every ending, per_finisher * finisher_count + to_charity
    /// equals the pot exactly, and payouts never exceed this
    /// challenge's own pot, so other challenges sharing the contract
    /// balance cannot be drained.
    pub fn settle(env: Env, challenge_id: u64) -> Result<(), Error> {
        let mut challenge = load_challenge(&env, challenge_id)?;
        if challenge.status == Status::Settled {
            return Ok(());
        }
        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        let now = env.ledger().timestamp();
        if now < challenge.end_time {
            return Err(Error::SettlementTooEarly);
        }
        if challenge.pending_checkins > 0
            && now < challenge.end_time.saturating_add(REVIEW_GRACE_SECS)
        {
            return Err(Error::SettlementTooEarly);
        }

        // Flip status BEFORE any transfer (checks-effects-interactions).
        challenge.status = Status::Settled;
        save_challenge(&env, &challenge);
        bump_challenge_ttls(&env, &challenge);

        let pot = challenge.pot;
        if pot == 0 {
            Settled { challenge_id, finisher_count: 0, per_finisher: 0, to_charity: 0 }
                .publish(&env);
            return Ok(());
        }

        let participants = load_participants(&env, challenge_id);
        let mut finishers: Vec<Address> = Vec::new(&env);
        for addr in participants.iter() {
            if let Some(p) = load_participant(&env, challenge_id, &addr) {
                if !p.failed && p.confirmed_checkins >= challenge.required_checkins {
                    finishers.push_back(addr);
                }
            }
        }

        let contract = env.current_contract_address();
        let finisher_count = finishers.len();
        let (per_finisher, to_charity) = if finisher_count == 0 {
            (0i128, pot)
        } else {
            match challenge.mode {
                SettlementMode::Split => {
                    let share = pot / finisher_count as i128;
                    let paid = share
                        .checked_mul(finisher_count as i128)
                        .ok_or(Error::Overflow)?;
                    let dust = pot.checked_sub(paid).ok_or(Error::Overflow)?;
                    (share, dust)
                }
                SettlementMode::Charity => {
                    let back = challenge.stake;
                    let paid = back
                        .checked_mul(finisher_count as i128)
                        .ok_or(Error::Overflow)?;
                    let rest = pot.checked_sub(paid).ok_or(Error::Overflow)?;
                    (back, rest)
                }
            }
        };

        for addr in finishers.iter() {
            transfer(&env, &challenge.asset, &contract, &addr, per_finisher);
        }
        transfer(
            &env,
            &challenge.asset,
            &contract,
            &load_charity_wallet(&env),
            to_charity,
        );

        Settled { challenge_id, finisher_count, per_finisher, to_charity }.publish(&env);
        Ok(())
    }

    /// Creator-only, before start_time: refund every participant in full.
    /// Idempotent if already cancelled. Participants who want out
    /// earlier can also leave() themselves before the start.
    pub fn cancel(env: Env, challenge_id: u64) -> Result<(), Error> {
        let mut challenge = load_challenge(&env, challenge_id)?;
        challenge.creator.require_auth();
        if challenge.status == Status::Cancelled {
            return Ok(());
        }
        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() >= challenge.start_time {
            return Err(Error::CancelTooLate);
        }

        // Flip status and zero the pot BEFORE refunding.
        let participants = load_participants(&env, challenge_id);
        challenge.status = Status::Cancelled;
        challenge.pot = 0;
        save_challenge(&env, &challenge);
        bump_challenge_ttls(&env, &challenge);

        let contract = env.current_contract_address();
        for addr in participants.iter() {
            transfer(
                &env,
                &challenge.asset,
                &contract,
                &addr,
                challenge.stake,
            );
        }
        Cancelled { challenge_id, refunded_count: participants.len() }.publish(&env);
        Ok(())
    }

    // -- Reads ---------------------------------------------------------------

    pub fn get_challenge(env: Env, challenge_id: u64) -> Result<Challenge, Error> {
        load_challenge(&env, challenge_id)
    }

    pub fn get_participant(
        env: Env,
        challenge_id: u64,
        participant: Address,
    ) -> Option<Participant> {
        load_participant(&env, challenge_id, &participant)
    }

    pub fn get_participants(env: Env, challenge_id: u64) -> Vec<Address> {
        load_participants(&env, challenge_id)
    }

    pub fn get_checkin(
        env: Env,
        challenge_id: u64,
        participant: Address,
        period: u32,
    ) -> Option<Checkin> {
        env.storage()
            .persistent()
            .get(&DataKey::Checkin(challenge_id, participant, period))
    }

    pub fn challenge_count(env: Env) -> u64 {
        let next: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1);
        next - 1
    }
}
