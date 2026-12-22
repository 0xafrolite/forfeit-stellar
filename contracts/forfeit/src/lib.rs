#![no_std]
//! Forfeit: social accountability staking escrow.
//!
//! Friends stake the contract asset (testnet XLM via its Stellar Asset
//! Contract for the MVP) into this contract on a goal. Each period a
//! participant submits a proof hash; a creator-chosen referee (disclosed
//! before anyone joins) confirms or rejects it. Other participants can
//! flag a confirmed check-in they believe is fake; once enough distinct
//! participants flag it (see dispute_checkin for the threshold), the
//! check-in reopens as Disputed and goes back to the referee, who either
//! upholds it (confirm, final for that proof) or overturns it (reject,
//! and the participant may resubmit in the same period). While disputed
//! a check-in counts as pending, not confirmed, so it holds settlement
//! for the review grace period exactly like an unreviewed check-in.
//! Participants who can no longer reach the required number of
//! confirmed check-ins, counting check-ins still pending referee
//! review, can be marked failed by
//! anyone. After the end time anyone can settle, except that settlement
//! waits for the referee review grace period while any check-in is
//! still pending, so nobody can front-run the referee at the end time
//! and turn an on-time proof into a failure. Finishers split the pot
//! (Split mode) or get their stake back with forfeits going to charity
//! (Charity mode). If nobody finishes, the whole pot goes to charity.
//!
//! There is no participant cap: challenges are meant to go viral.
//! Settlement therefore never loops over participants. Running counters
//! (participant, finisher and failed counts) make settle and cancel
//! O(1) in the number of participants. The charity amount is sent in
//! the settle transaction itself (one bounded transfer); finisher
//! payouts and cancelled-challenge refunds are pull payments, claimed
//! one participant at a time with claim(). Participants are stored one
//! entry per participant plus one index entry per participant, so join
//! and leave are O(1) too, and enumeration reads are paginated.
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
// Bounds exist so storage entries can be kept alive for the whole
// challenge life within the network maximum entry TTL (about 180
// days) and so per-participant work stays bounded. There is
// deliberately no participant cap: join, leave, settle, cancel and
// claim are all O(1) in the number of participants, so a viral
// challenge can always settle. The only participant-count bound is
// the u32 counter itself, checked on every join.

/// Maximum participants returned by one get_participants_page read.
/// This is a read page size, not a participant cap.
pub const MAX_PAGE_SIZE: u32 = 100;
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
    pub mode: SettlementMode,
    pub status: Status,
    /// Total staked, net of pre-start leaves. Kept after settle and
    /// cancel as the conservation total: claims paid plus the charity
    /// amount always equal the pot exactly. The contract balance for
    /// this challenge falls as participants claim.
    pub pot: i128,
    /// Running counters, maintained incrementally so settle and cancel
    /// never loop over participants. finisher_count counts participants
    /// whose confirmed check-ins reached required_checkins (see the
    /// finisher flag on Participant); it is frozen once settled or
    /// cancelled, so after settle it is the settlement snapshot.
    pub participant_count: u32,
    pub finisher_count: u32,
    pub failed_count: u32,
    /// Check-ins awaiting a referee decision: submitted but not yet
    /// confirmed or rejected, plus confirmed check-ins reopened by a
    /// dispute and awaiting re-review. While this is non-zero,
    /// settlement waits for the review grace period.
    pub pending_checkins: u32,
    /// Settlement fields, set by settle or cancel, zero while Open.
    /// claim_amount is what each entitled participant pulls with
    /// claim(): the per-finisher share in Split mode, the stake in
    /// Charity mode and on cancel, zero if nobody finished.
    pub claim_amount: i128,
    /// Amount sent to the charity pool wallet by settle itself (split
    /// dust, forfeits in Charity mode, or the whole pot if nobody
    /// finished). Zero while Open and on cancel.
    pub charity_amount: i128,
    /// True once no charity amount is outstanding: after settle sent
    /// charity_amount (vacuously true when it is zero) and after
    /// cancel, where no charity amount is due.
    pub charity_paid: bool,
    /// Pull-payment progress: how many participants have claimed and
    /// the total paid out through claim() so far.
    pub claimed_count: u32,
    pub total_claimed: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Participant {
    pub address: Address,
    /// Position in the challenge enumeration (the ParticipantIndex
    /// entry at this index points back to this address). Leave uses
    /// swap-remove against this index, so it can change when another
    /// participant leaves before the start.
    pub index: u32,
    pub confirmed_checkins: u32,
    /// Check-ins awaiting a referee decision: submitted check-ins
    /// not yet reviewed, plus disputed check-ins awaiting re-review.
    /// Counted as potentially confirmable by mark_failed, so a slow
    /// referee can never cause an irreversible failure marking.
    pub pending_checkins: u32,
    pub failed: bool,
    /// Finisher: set in the confirm that takes confirmed_checkins to
    /// required_checkins. The one way it is unset is a dispute that
    /// reopens a confirmed check-in and drops confirmed_checkins back
    /// below required_checkins; a referee uphold that restores the
    /// count sets it again. A finisher cannot be marked failed and
    /// cannot leave (leaving closes at the start), so at settle time
    /// the finishers are exactly the flagged participants and
    /// finisher_count is exact.
    pub finisher: bool,
    /// True once this participant has pulled their payout or refund
    /// with claim(). A second claim is rejected.
    pub claimed: bool,
    pub joined: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CheckinStatus {
    Pending = 0,
    Confirmed = 1,
    Rejected = 2,
    /// Was Confirmed, then enough other participants flagged it to
    /// reopen it for referee re-review. Counts as pending, not
    /// confirmed, until the referee upholds (Confirmed) or overturns
    /// (Rejected) it.
    Disputed = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Checkin {
    pub proof_hash: BytesN<32>,
    pub status: CheckinStatus,
    /// Distinct participants who have flagged this proof as fake.
    /// Zero on submission and on resubmission of a new proof after a
    /// rejection. Kept after a dispute is upheld, so readers can see
    /// the proof was disputed and upheld; an upheld proof cannot be
    /// flagged again.
    pub dispute_flags: u32,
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
    /// Enumeration entry: (challenge_id, index) to participant address,
    /// for index in 0..participant_count. One entry per participant,
    /// so join and leave never rewrite an unbounded list.
    ParticipantIndex(u64, u32),
    Checkin(u64, Address, u32),
    /// One dispute flag: (challenge_id, participant, period, disputer)
    /// to the proof hash that was flagged. Storing the hash means the
    /// same disputer can flag a different proof resubmitted for the
    /// same period after a rejection, but can never flag the same
    /// proof twice.
    DisputeFlag(u64, Address, u32, Address),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidParams = 1,
    ChallengeNotFound = 2,
    NotOpen = 3,
    AlreadyJoined = 4,
    // Code 5 was ChallengeFull before the participant cap was removed.
    // It stays unused so every other error code keeps its number.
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
    /// claim() called while the challenge is still Open, before
    /// settle or cancel fixed the claim amount.
    ClaimNotReady = 21,
    /// claim() called by a participant who already claimed.
    AlreadyClaimed = 22,
    /// claim() called after settle by a participant who is not a
    /// finisher, so nothing is payable to them.
    NothingToClaim = 23,
    /// dispute_checkin() called on a check-in that is not Confirmed
    /// (still Pending, or Rejected), so there is no confirmed proof
    /// to flag.
    CheckinNotConfirmed = 24,
    /// dispute_checkin() called by a participant on their own proof.
    CannotDisputeOwnCheckin = 25,
    /// dispute_checkin() called by a participant who already flagged
    /// this exact proof. One flag per participant per proof.
    DuplicateDisputeFlag = 26,
    /// dispute_checkin() called on a check-in that is already
    /// Disputed and awaiting re-review, or that was disputed and
    /// upheld by the referee, which is final for that proof.
    CheckinAlreadyDisputed = 27,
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

/// One participant flagged a confirmed check-in. Emitted for every
/// recorded flag, including the flag that reaches the threshold and
/// reopens the check-in (which also emits CheckinDisputed).
#[contractevent]
pub struct CheckinFlagged {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub period: u32,
    pub disputer: Address,
    /// Flag count after this flag.
    pub dispute_flags: u32,
    /// Flags needed to reopen this check-in.
    pub threshold: u32,
}

/// The flag threshold was reached: the check-in is now Disputed and
/// back with the referee. It counts as pending, not confirmed, until
/// the referee upholds or overturns it.
#[contractevent]
pub struct CheckinDisputed {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub period: u32,
    pub dispute_flags: u32,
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
    /// Amount each finisher can now pull with claim(). Not paid by
    /// settle itself.
    pub per_finisher: i128,
    /// Amount settle sent to the charity pool wallet in the same
    /// transaction.
    pub to_charity: i128,
}

#[contractevent]
pub struct Cancelled {
    #[topic]
    pub challenge_id: u64,
    /// Participants entitled to pull a refund with claim(). Cancel
    /// itself pays nobody, so this is not a refunded count.
    pub participant_count: u32,
    /// Refund each entitled participant can pull: the stake.
    pub refund_amount: i128,
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub challenge_id: u64,
    pub participant: Address,
    pub amount: i128,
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

/// Extend the challenge and instance entries without rewriting their
/// values. Called by mutating entry points so a challenge cannot be
/// archived mid-challenge. Participant, index and check-in entries are
/// extended when written, to cover the whole challenge life plus the
/// review grace and buffer, so they need no separate bumping: the
/// longest possible need (137 days) is below the network maximum TTL.
fn bump_challenge_ttls(env: &Env, challenge: &Challenge) {
    let extend_to = ttl_extend_to(env, challenge.end_time);
    let key = DataKey::Challenge(challenge.id);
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

fn load_participant_at(env: &Env, id: u64, index: u32) -> Option<Address> {
    env.storage()
        .persistent()
        .get(&DataKey::ParticipantIndex(id, index))
}

fn save_participant_index(env: &Env, challenge: &Challenge, index: u32, addr: &Address) {
    let key = DataKey::ParticipantIndex(challenge.id, index);
    env.storage().persistent().set(&key, addr);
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

fn save_dispute_flag(
    env: &Env,
    challenge: &Challenge,
    participant: &Address,
    period: u32,
    disputer: &Address,
    proof_hash: &BytesN<32>,
) {
    let key = DataKey::DisputeFlag(
        challenge.id,
        participant.clone(),
        period,
        disputer.clone(),
    );
    env.storage().persistent().set(&key, proof_hash);
    let extend_to = ttl_extend_to(env, challenge.end_time);
    env.storage()
        .persistent()
        .extend_ttl(&key, extend_to, extend_to);
}

/// Distinct flags needed to reopen a confirmed check-in, from the
/// participant count: 1 in a two-participant challenge (the only
/// other participant), otherwise a tenth of the participants rounded
/// up, at least 2 and at most 10, and never more than the number of
/// participants other than the proof owner. A single-participant
/// challenge returns 1 but is unreachable, because the sole
/// participant cannot flag their own proof and nobody else is a
/// participant. The count cannot change once check-ins exist (joining
/// and leaving close at the start), so the threshold is stable for
/// the whole dispute window.
fn dispute_threshold(participant_count: u32) -> u32 {
    if participant_count <= 2 {
        return 1;
    }
    let tenth = participant_count / 10 + u32::from(participant_count % 10 != 0);
    core::cmp::min(
        core::cmp::min(10, core::cmp::max(2, tenth)),
        participant_count - 1,
    )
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
    /// deliberately no charity parameter, no asset parameter and no
    /// participant cap: charity payouts always go to the project
    /// charity pool wallet set by the owner, stakes are always in the
    /// contract asset fixed at deploy time, and any number of
    /// participants may join before the start.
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
            || start_time <= now
            || start_time > now.saturating_add(MAX_START_DELAY_SECS)
            || referee == contract
            || referee == asset
            || creator == contract
            || creator == asset
        {
            // Note: there is no stake-times-participants overflow check
            // here because there is no participant cap to multiply by.
            // Join checks pot + stake with checked arithmetic instead,
            // so a pot can never wrap; the join that would overflow
            // i128 is rejected with Error::Overflow.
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
            mode,
            status: Status::Open,
            pot: 0,
            participant_count: 0,
            finisher_count: 0,
            failed_count: 0,
            pending_checkins: 0,
            claim_amount: 0,
            charity_amount: 0,
            charity_paid: false,
            claimed_count: 0,
            total_claimed: 0,
        };
        save_challenge(&env, &challenge);
        bump_instance(&env, ttl_extend_to(&env, end_time));

        Created { challenge_id: id, creator, referee, stake, start_time, end_time }
            .publish(&env);
        Ok(id)
    }

    /// Join by staking. Only before start_time, with no participant
    /// cap; the referee may not join (they must never confirm their
    /// own proof). The creator may join provided they are not the
    /// referee. O(1): writes one participant entry and one index
    /// entry, never a list of all participants.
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

        let stake = challenge.stake;
        let asset = challenge.asset.clone();
        let contract = env.current_contract_address();
        // Checked before any write or transfer: the pot and the
        // participant counter can never wrap. With no participant cap
        // this is the only pot bound, and it is exact.
        let new_pot = challenge.pot.checked_add(stake).ok_or(Error::Overflow)?;
        let index = challenge.participant_count;
        let new_count = index.checked_add(1).ok_or(Error::Overflow)?;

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
                index,
                confirmed_checkins: 0,
                pending_checkins: 0,
                failed: false,
                finisher: false,
                claimed: false,
                joined: true,
            },
        );
        save_participant_index(&env, &challenge, index, &participant);

        challenge.pot = new_pot;
        challenge.participant_count = new_count;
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
    /// has started, so a leaver can never be a finisher or failed and
    /// those counters need no adjustment. A participant who left may
    /// join again before start. O(1) swap-remove: the last participant
    /// in the enumeration moves into the leaver's index slot.
    pub fn leave(env: Env, challenge_id: u64, participant: Address) -> Result<(), Error> {
        participant.require_auth();
        let mut challenge = load_challenge(&env, challenge_id)?;

        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() >= challenge.start_time {
            return Err(Error::LeaveTooLate);
        }
        let leaver = load_participant(&env, challenge_id, &participant)
            .ok_or(Error::NotParticipant)?;

        // Effects before interaction; a failed refund reverts all.
        // Swap-remove from the enumeration without looping: move the
        // last participant into the leaver's slot and fix their stored
        // index, then drop the last index entry.
        let last_index = challenge
            .participant_count
            .checked_sub(1)
            .ok_or(Error::Overflow)?;
        if leaver.index != last_index {
            let moved_addr = load_participant_at(&env, challenge_id, last_index)
                .ok_or(Error::NotParticipant)?;
            let mut moved = load_participant(&env, challenge_id, &moved_addr)
                .ok_or(Error::NotParticipant)?;
            moved.index = leaver.index;
            save_participant(&env, &challenge, &moved);
            save_participant_index(&env, &challenge, leaver.index, &moved_addr);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::ParticipantIndex(challenge_id, last_index));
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
    /// Resubmission is allowed only after the referee rejected the period,
    /// including a rejection that overturned a disputed check-in. A
    /// resubmitted proof starts with zero dispute flags; participants who
    /// flagged the rejected proof may flag the new proof, unless the
    /// resubmitted hash is identical to the one they already flagged.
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
                dispute_flags: 0,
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

    /// Referee-only: confirm a pending check-in, or uphold a disputed
    /// check-in, restoring its confirmed count and finisher status.
    /// Upholding is final for that proof: it cannot be flagged again.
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

    /// Referee-only: reject a pending check-in, or overturn a disputed
    /// check-in (participant may resubmit within the same period).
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

    /// Flag another participant's confirmed check-in as fake proof.
    /// Returns the flag count after this flag. Only a participant of
    /// the same challenge may flag, never their own proof, and only
    /// once per proof. The referee can never flag, because the
    /// referee may not join.
    ///
    /// Below the threshold (see dispute_threshold) the flag is only
    /// recorded and the check-in stays Confirmed with every counter
    /// unchanged. The flag that reaches the threshold reopens the
    /// check-in: status becomes Disputed, the participant's confirmed
    /// count drops by one and their pending count (and the
    /// challenge's) rises by one, so the check-in counts as pending
    /// for mark_failed and holds settlement for the review grace
    /// period exactly like an unreviewed check-in. If that drop takes
    /// a finisher below required_checkins, the finisher flag and
    /// finisher_count drop with it. The referee then upholds with
    /// confirm_checkin (restoring the counts, final for that proof)
    /// or overturns with reject_checkin (the participant may resubmit
    /// in the same period). Further flags while Disputed are
    /// rejected, and an upheld proof cannot be flagged again, so one
    /// proof can be reopened at most once.
    ///
    /// Flagging is possible while the challenge is Open, including
    /// after end_time and after the review grace period, up to
    /// settlement: settlement is the finality point, as it already is
    /// for referee review. A dispute reopened after the grace period
    /// therefore does not hold settlement back, so participants who
    /// want the referee to re-review should flag before the grace
    /// period ends.
    pub fn dispute_checkin(
        env: Env,
        challenge_id: u64,
        participant: Address,
        period: u32,
        disputer: Address,
    ) -> Result<u32, Error> {
        disputer.require_auth();
        let mut challenge = load_challenge(&env, challenge_id)?;
        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if period >= challenge.num_periods {
            return Err(Error::InvalidPeriod);
        }
        if load_participant(&env, challenge_id, &disputer).is_none() {
            return Err(Error::NotParticipant);
        }
        if disputer == participant {
            return Err(Error::CannotDisputeOwnCheckin);
        }
        // Load the proof owner before mutating anything, so the
        // threshold transition below can never half-apply.
        let mut p =
            load_participant(&env, challenge_id, &participant).ok_or(Error::NotParticipant)?;
        let mut checkin: Checkin = env
            .storage()
            .persistent()
            .get(&DataKey::Checkin(
                challenge_id,
                participant.clone(),
                period,
            ))
            .ok_or(Error::CheckinNotFound)?;
        match checkin.status {
            CheckinStatus::Confirmed => {}
            CheckinStatus::Disputed => return Err(Error::CheckinAlreadyDisputed),
            CheckinStatus::Pending | CheckinStatus::Rejected => {
                return Err(Error::CheckinNotConfirmed)
            }
        }
        let threshold = dispute_threshold(challenge.participant_count);
        if checkin.dispute_flags >= threshold {
            // Confirmed with a full flag count can only mean the
            // referee already upheld this proof after a dispute.
            // That decision is final for this proof.
            return Err(Error::CheckinAlreadyDisputed);
        }
        let flag_key = DataKey::DisputeFlag(
            challenge_id,
            participant.clone(),
            period,
            disputer.clone(),
        );
        if let Some(flagged_proof) = env
            .storage()
            .persistent()
            .get::<DataKey, BytesN<32>>(&flag_key)
        {
            if flagged_proof == checkin.proof_hash {
                return Err(Error::DuplicateDisputeFlag);
            }
            // A different proof was resubmitted for this period after
            // a rejection, so this participant may flag the new proof.
            // The entry below is overwritten with the new hash.
        }

        let flags = checkin
            .dispute_flags
            .checked_add(1)
            .ok_or(Error::Overflow)?;
        let reopen = flags >= threshold;
        if reopen {
            // Confirmed becomes pending. Every counter move is
            // computed before any write, so an inconsistency fails
            // cleanly instead of half-applying the reopen.
            p.confirmed_checkins = p
                .confirmed_checkins
                .checked_sub(1)
                .ok_or(Error::Overflow)?;
            p.pending_checkins = p.pending_checkins.checked_add(1).ok_or(Error::Overflow)?;
            challenge.pending_checkins = challenge
                .pending_checkins
                .checked_add(1)
                .ok_or(Error::Overflow)?;
            if p.finisher && p.confirmed_checkins < challenge.required_checkins {
                p.finisher = false;
                challenge.finisher_count = challenge
                    .finisher_count
                    .checked_sub(1)
                    .ok_or(Error::Overflow)?;
            }
            checkin.status = CheckinStatus::Disputed;
        }
        checkin.dispute_flags = flags;

        save_dispute_flag(
            &env,
            &challenge,
            &participant,
            period,
            &disputer,
            &checkin.proof_hash,
        );
        save_checkin(&env, &challenge, &participant, period, &checkin);
        if reopen {
            save_participant(&env, &challenge, &p);
            save_challenge(&env, &challenge);
        }
        bump_challenge_ttls(&env, &challenge);

        CheckinFlagged {
            challenge_id,
            participant: participant.clone(),
            period,
            disputer,
            dispute_flags: flags,
            threshold,
        }
        .publish(&env);
        if reopen {
            CheckinDisputed { challenge_id, participant, period, dispute_flags: flags }
                .publish(&env);
        }
        Ok(flags)
    }

    fn review_checkin(
        env: &Env,
        mut challenge: Challenge,
        participant: &Address,
        period: u32,
        confirm: bool,
    ) -> Result<(), Error> {
        // Confirming/rejecting after end_time but before settlement is
        // allowed: the referee may need to review the final period or
        // re-review a disputed check-in. Settlement cannot front-run
        // this while check-ins are pending, disputed ones included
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
        // Reviewable from Pending (first review) and from Disputed
        // (re-review after participants flagged a confirmed proof).
        // Confirmed and Rejected are not reviewable; a confirmed
        // proof can only come back through dispute_checkin.
        if checkin.status != CheckinStatus::Pending
            && checkin.status != CheckinStatus::Disputed
        {
            return Err(Error::CheckinNotPending);
        }
        // Load the participant before mutating anything. A check-in can
        // only exist for a joined participant, but fail cleanly rather
        // than half-applying a review if state ever disagrees.
        let mut p =
            load_participant(env, challenge.id, participant).ok_or(Error::NotParticipant)?;

        // Counter maths is identical from Pending and from Disputed,
        // because dispute_checkin already moved the check-in from
        // confirmed to pending when it reopened. So confirming adds
        // one confirmed and removes one pending in both cases, which
        // restores a disputed check-in exactly, and rejecting only
        // removes one pending in both cases: a disputed check-in was
        // already taken out of the confirmed count at dispute time
        // and must not be subtracted again here. dispute_flags is
        // left as recorded: kept on an upheld proof so it cannot be
        // flagged again, and reset by resubmission after a rejection.
        // Every move is computed before any write.
        let participant_pending = p.pending_checkins.checked_sub(1).ok_or(Error::Overflow)?;
        let challenge_pending = challenge
            .pending_checkins
            .checked_sub(1)
            .ok_or(Error::Overflow)?;
        let confirmed_checkins = if confirm {
            p.confirmed_checkins
                .checked_add(1)
                .ok_or(Error::Overflow)?
        } else {
            p.confirmed_checkins
        };
        let becomes_finisher = confirm
            && !p.failed
            && !p.finisher
            && confirmed_checkins >= challenge.required_checkins;
        let finisher_count = if becomes_finisher {
            challenge
                .finisher_count
                .checked_add(1)
                .ok_or(Error::Overflow)?
        } else {
            challenge.finisher_count
        };

        checkin.status = if confirm {
            CheckinStatus::Confirmed
        } else {
            CheckinStatus::Rejected
        };
        save_checkin(env, &challenge, participant, period, &checkin);

        p.pending_checkins = participant_pending;
        p.confirmed_checkins = confirmed_checkins;
        // Finisher transition: the confirm that reaches
        // required_checkins flags the participant and increments the
        // running finisher counter that settle later reads in O(1).
        // Further confirms do not recount. The same transition
        // restores a finisher whose disputed check-in is upheld,
        // because the dispute cleared the flag when it dropped the
        // confirmed count below required. A failed participant can
        // never reach this: mark_failed only fires when confirmed
        // plus pending (disputed check-ins included) plus remaining
        // periods is already below required, so even confirming
        // every pending check-in falls short. The failed check is
        // defence in depth.
        if becomes_finisher {
            p.finisher = true;
        }
        save_participant(env, &challenge, &p);

        challenge.pending_checkins = challenge_pending;
        challenge.finisher_count = finisher_count;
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
    /// where elapsed periods are fully-ended periods. Pending check-ins,
    /// disputed ones awaiting re-review included, count as potentially
    /// confirmable, so a slow referee can never make an on-time
    /// participant irreversibly failed. The remaining term may
    /// double-count the current period (if its check-in is
    /// already pending or confirmed), which only ever delays a failure
    /// marking, never causes a false one. Also covers now >= end_time
    /// with confirmed + pending < required.
    pub fn mark_failed(env: Env, challenge_id: u64, participant: Address) -> Result<(), Error> {
        let mut challenge = load_challenge(&env, challenge_id)?;
        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        let mut p =
            load_participant(&env, challenge_id, &participant).ok_or(Error::NotParticipant)?;
        if p.failed {
            return Err(Error::AlreadyFailed);
        }
        if p.finisher {
            // A guaranteed finisher has confirmed >= required, so the
            // reachability maths below would reject this anyway; the
            // explicit guard keeps finisher and failed mutually
            // exclusive by construction.
            return Err(Error::CannotMarkFailedYet);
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
        challenge.failed_count = challenge
            .failed_count
            .checked_add(1)
            .ok_or(Error::Overflow)?;
        save_challenge(&env, &challenge);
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
    /// turn on-time but unreviewed proof into a failure. Disputed
    /// check-ins count in pending_checkins, so a reopened proof holds
    /// settlement for the same grace period while the referee
    /// re-reviews it. Once the referee has reviewed everything,
    /// settlement is immediate. If the referee never reviews, pending
    /// and disputed check-ins count as unconfirmed after the grace
    /// period and funds still move.
    ///
    /// Split mode: finishers share the pot equally, dust to charity.
    /// Charity mode: finishers get their stake back, the rest to charity.
    /// No finishers: the entire pot goes to charity.
    ///
    /// O(1) in the number of participants: the finishers are exactly
    /// the participants flagged finisher when their confirmed count
    /// reached required_checkins, so finisher_count is already exact
    /// and nobody is looped over. Pending check-ins left unreviewed
    /// after the grace period simply never set that flag, and a
    /// disputed check-in left unreviewed already had the flag and the
    /// confirmed count removed when it reopened. Settle stores
    /// claim_amount and charity_amount on the challenge, sends
    /// the charity amount in this same transaction (one bounded
    /// transfer, to the charity wallet current at settle time), and
    /// finishers then pull claim_amount each with claim().
    /// In every ending, claim_amount * finisher_count + charity_amount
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

        let pot = challenge.pot;
        let finisher_count = challenge.finisher_count;
        let (claim_amount, charity_amount) = if finisher_count == 0 {
            // Covers pot == 0 (nobody joined, or everyone left): the
            // whole pot, possibly zero, is the charity amount.
            (0i128, pot)
        } else {
            match challenge.mode {
                SettlementMode::Split => {
                    let share = pot / finisher_count as i128;
                    let claimable = share
                        .checked_mul(finisher_count as i128)
                        .ok_or(Error::Overflow)?;
                    let dust = pot.checked_sub(claimable).ok_or(Error::Overflow)?;
                    (share, dust)
                }
                SettlementMode::Charity => {
                    let back = challenge.stake;
                    let claimable = back
                        .checked_mul(finisher_count as i128)
                        .ok_or(Error::Overflow)?;
                    let rest = pot.checked_sub(claimable).ok_or(Error::Overflow)?;
                    (back, rest)
                }
            }
        };

        // Flip status and store the settlement BEFORE the charity
        // transfer (checks-effects-interactions). A failed transfer
        // reverts the whole transaction, so charity_paid can be set
        // here and still only persist if the transfer lands.
        challenge.status = Status::Settled;
        challenge.claim_amount = claim_amount;
        challenge.charity_amount = charity_amount;
        challenge.charity_paid = true;
        save_challenge(&env, &challenge);
        bump_challenge_ttls(&env, &challenge);

        transfer(
            &env,
            &challenge.asset,
            &env.current_contract_address(),
            &load_charity_wallet(&env),
            charity_amount,
        );

        Settled {
            challenge_id,
            finisher_count,
            per_finisher: claim_amount,
            to_charity: charity_amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Pull payment: a finisher claims their settlement amount after
    /// settle, or any remaining participant claims their stake refund
    /// after cancel. Returns the amount paid. Requires the
    /// participant's own authorization, so nobody can claim for, or
    /// divert, someone else's payout; the money always goes to the
    /// participant address itself.
    ///
    /// Rejections, all typed: ClaimNotReady while the challenge is
    /// still Open, NotParticipant for an address that never joined or
    /// left before the start, AlreadyClaimed on a second claim, and
    /// NothingToClaim for a non-finisher after settle. An entitled
    /// claim always pays at least the stake in Charity mode and on
    /// cancel, and at least one stroop in Split mode, because the
    /// pot is stake times participant_count and finishers never
    /// outnumber participants.
    pub fn claim(env: Env, challenge_id: u64, participant: Address) -> Result<i128, Error> {
        participant.require_auth();
        let mut challenge = load_challenge(&env, challenge_id)?;
        if challenge.status == Status::Open {
            return Err(Error::ClaimNotReady);
        }
        let mut p =
            load_participant(&env, challenge_id, &participant).ok_or(Error::NotParticipant)?;
        if p.claimed {
            return Err(Error::AlreadyClaimed);
        }
        let amount = match challenge.status {
            Status::Settled => {
                if !p.finisher {
                    return Err(Error::NothingToClaim);
                }
                challenge.claim_amount
            }
            Status::Cancelled => challenge.claim_amount,
            Status::Open => return Err(Error::ClaimNotReady),
        };

        // Effects before interaction; a failed transfer reverts all,
        // including the claimed flag.
        p.claimed = true;
        save_participant(&env, &challenge, &p);
        challenge.claimed_count = challenge
            .claimed_count
            .checked_add(1)
            .ok_or(Error::Overflow)?;
        challenge.total_claimed = challenge
            .total_claimed
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        save_challenge(&env, &challenge);
        bump_challenge_ttls(&env, &challenge);

        transfer(
            &env,
            &challenge.asset,
            &env.current_contract_address(),
            &participant,
            amount,
        );

        Claimed { challenge_id, participant, amount }.publish(&env);
        Ok(amount)
    }

    /// Creator-only, before start_time: cancel the challenge. O(1):
    /// cancel itself pays nobody, however many participants joined.
    /// Every remaining participant then pulls a full stake refund
    /// with claim(), so refund claims plus zero charity equal the pot
    /// exactly. Idempotent if already cancelled. Participants who
    /// want out earlier can also leave() themselves before the start
    /// for an immediate refund.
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

        challenge.status = Status::Cancelled;
        challenge.claim_amount = challenge.stake;
        challenge.charity_amount = 0;
        challenge.charity_paid = true;
        save_challenge(&env, &challenge);
        bump_challenge_ttls(&env, &challenge);

        Cancelled {
            challenge_id,
            participant_count: challenge.participant_count,
            refund_amount: challenge.stake,
        }
        .publish(&env);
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

    pub fn get_participant_count(env: Env, challenge_id: u64) -> Result<u32, Error> {
        Ok(load_challenge(&env, challenge_id)?.participant_count)
    }

    /// One bounded page of the participant enumeration, in index
    /// order. `limit` is capped at MAX_PAGE_SIZE (100) entries per
    /// call: a read page size, not a participant cap. A start at or
    /// past the participant count, or a limit of zero, returns an
    /// empty page. Order is join order except that a pre-start leave
    /// swap-removes, moving the last participant into the leaver's
    /// slot, so clients must not treat order as stable across leaves.
    /// There is deliberately no unbounded get_participants read.
    pub fn get_participants_page(
        env: Env,
        challenge_id: u64,
        start: u32,
        limit: u32,
    ) -> Result<Vec<Address>, Error> {
        let challenge = load_challenge(&env, challenge_id)?;
        let limit = core::cmp::min(limit, MAX_PAGE_SIZE);
        let end = core::cmp::min(
            start as u64 + limit as u64,
            challenge.participant_count as u64,
        ) as u32;
        let mut page = Vec::new(&env);
        let mut index = start;
        while index < end {
            if let Some(addr) = load_participant_at(&env, challenge_id, index) {
                page.push_back(addr);
            }
            index += 1;
        }
        Ok(page)
    }

    /// Amount claim() would pay this participant right now, or zero
    /// if nothing is claimable (challenge still Open, not a
    /// participant, already claimed, or not a finisher after settle).
    pub fn get_claimable(env: Env, challenge_id: u64, participant: Address) -> i128 {
        let challenge = match load_challenge(&env, challenge_id) {
            Ok(c) => c,
            Err(_) => return 0,
        };
        if challenge.status == Status::Open {
            return 0;
        }
        let p = match load_participant(&env, challenge_id, &participant) {
            Some(p) => p,
            None => return 0,
        };
        if p.claimed {
            return 0;
        }
        match challenge.status {
            Status::Settled if !p.finisher => 0,
            Status::Settled | Status::Cancelled => challenge.claim_amount,
            Status::Open => 0,
        }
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

    /// Distinct flags needed to reopen a confirmed check-in in this
    /// challenge, so clients can show flag progress against the same
    /// threshold dispute_checkin enforces.
    pub fn get_dispute_threshold(env: Env, challenge_id: u64) -> Result<u32, Error> {
        Ok(dispute_threshold(
            load_challenge(&env, challenge_id)?.participant_count,
        ))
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
