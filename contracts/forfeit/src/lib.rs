#![no_std]
//! Forfeit: social accountability staking escrow.
//!
//! Friends stake an asset (testnet XLM via its Stellar Asset Contract for
//! the MVP) into this contract on a goal. Each period a participant submits
//! a proof hash; a creator-chosen referee (disclosed before anyone joins)
//! confirms or rejects it. Participants who can no longer reach the
//! required number of confirmed check-ins can be marked failed by anyone.
//! After the end time anyone can settle: finishers split the pot (Split
//! mode) or get their stake back with forfeits going to charity (Charity
//! mode). If nobody finishes, the whole pot goes to charity.
//!
//! Charity policy: the charity pool is the project's own public wallet.
//! It is fixed at contract level by the owner at deploy time and can only
//! be changed by the owner (set_charity_wallet, which emits an event so
//! every change is tracked on-chain). Challenge creators, participants
//! and referees can never choose the charity wallet.
//!
//! There is deliberately NO upgrade path and NO withdrawal function:
//! funds only ever move by the rules fixed at creation, and the single
//! owner power is setting the public charity pool wallet.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, String, Vec,
};

#[cfg(test)]
mod test;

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
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Participant {
    pub address: Address,
    pub confirmed_checkins: u32,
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
}


// ---------------------------------------------------------------------------
// Events (#[contractevent]; challenge_id is an indexed topic)
// ---------------------------------------------------------------------------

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
    pub stake: i128,
    pub start_time: u64,
}

#[contractevent]
pub struct Joined {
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

// Storage TTL: extend on every write so challenge state is not archived
// mid-challenge. ~5s/ledger: threshold ≈ 5.8 days, extend-to ≈ 29 days.
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 500_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn load_challenge(env: &Env, id: u64) -> Result<Challenge, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Challenge(id))
        .ok_or(Error::ChallengeNotFound)
}

fn save_challenge(env: &Env, challenge: &Challenge) {
    let key = DataKey::Challenge(challenge.id);
    env.storage().persistent().set(&key, challenge);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn load_participant(env: &Env, id: u64, addr: &Address) -> Option<Participant> {
    env.storage()
        .persistent()
        .get(&DataKey::Participant(id, addr.clone()))
}

fn save_participant(env: &Env, id: u64, participant: &Participant) {
    let key = DataKey::Participant(id, participant.address.clone());
    env.storage().persistent().set(&key, participant);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn load_participants(env: &Env, id: u64) -> Vec<Address> {
    env.storage()
        .persistent()
        .get(&DataKey::Participants(id))
        .unwrap_or_else(|| Vec::new(env))
}

fn save_participants(env: &Env, id: u64, participants: &Vec<Address>) {
    let key = DataKey::Participants(id);
    env.storage().persistent().set(&key, participants);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn save_checkin(env: &Env, id: u64, addr: &Address, period: u32, checkin: &Checkin) {
    let key = DataKey::Checkin(id, addr.clone(), period);
    env.storage().persistent().set(&key, checkin);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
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

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct ForfeitContract;

#[contractimpl]
impl ForfeitContract {
    /// Deploy-time initialization. `owner` is the project owner (the only
    /// address that can ever set the charity pool wallet) and
    /// `charity_wallet` is the project's public charity pool wallet.
    pub fn __constructor(env: Env, owner: Address, charity_wallet: Address) {
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage()
            .instance()
            .set(&DataKey::CharityWallet, &charity_wallet);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        CharityWalletSet {
            owner,
            old_wallet: charity_wallet.clone(),
            new_wallet: charity_wallet,
        }
        .publish(&env);
    }

    /// Owner-only: set or rotate the public charity pool wallet. Emits
    /// CharityWalletSet so the change is tracked on-chain. Creators,
    /// participants and referees cannot call this successfully because it
    /// requires the owner's authorization.
    pub fn set_charity_wallet(env: Env, new_wallet: Address) {
        let owner = load_owner(&env);
        owner.require_auth();
        let old_wallet = load_charity_wallet(&env);
        env.storage()
            .instance()
            .set(&DataKey::CharityWallet, &new_wallet);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        CharityWalletSet { owner, old_wallet, new_wallet }.publish(&env);
    }

    pub fn get_owner(env: Env) -> Address {
        load_owner(&env)
    }

    pub fn get_charity_wallet(env: Env) -> Address {
        load_charity_wallet(&env)
    }

    /// Create a challenge. Returns its id (starting at 1). Note there is
    /// deliberately no charity parameter: charity payouts always go to the
    /// project charity pool wallet set by the owner.
    #[allow(clippy::too_many_arguments)]
    pub fn create_challenge(
        env: Env,
        creator: Address,
        referee: Address,
        title: String,
        stake: i128,
        asset: Address,
        start_time: u64,
        period_secs: u64,
        num_periods: u32,
        required_checkins: u32,
        max_participants: u32,
        mode: SettlementMode,
    ) -> Result<u64, Error> {
        creator.require_auth();

        let now = env.ledger().timestamp();
        if stake <= 0
            || period_secs == 0
            || num_periods == 0
            || required_checkins == 0
            || required_checkins > num_periods
            || max_participants < 2
            || start_time <= now
        {
            return Err(Error::InvalidParams);
        }
        let duration = period_secs
            .checked_mul(num_periods as u64)
            .ok_or(Error::InvalidParams)?;
        let end_time = start_time
            .checked_add(duration)
            .ok_or(Error::InvalidParams)?;

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        let challenge = Challenge {
            id,
            creator: creator.clone(),
            referee,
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
        };
        save_challenge(&env, &challenge);
        save_participants(&env, id, &Vec::new(&env));

        Created { challenge_id: id, creator, stake, start_time }.publish(&env);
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
        if load_participant(&env, challenge_id, &participant).is_some() {
            return Err(Error::AlreadyJoined);
        }
        if challenge.participant_count >= challenge.max_participants {
            return Err(Error::ChallengeFull);
        }

        // Effects before interaction; a failed transfer reverts everything.
        save_participant(
            &env,
            challenge_id,
            &Participant {
                address: participant.clone(),
                confirmed_checkins: 0,
                failed: false,
                joined: true,
            },
        );
        let mut participants = load_participants(&env, challenge_id);
        participants.push_back(participant.clone());
        save_participants(&env, challenge_id, &participants);

        challenge.pot += challenge.stake;
        challenge.participant_count += 1;
        let stake = challenge.stake;
        let asset = challenge.asset.clone();
        save_challenge(&env, &challenge);

        transfer(
            &env,
            &asset,
            &participant,
            &env.current_contract_address(),
            stake,
        );

        Joined { challenge_id, participant, stake }.publish(&env);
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
        let challenge = load_challenge(&env, challenge_id)?;

        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        let p = load_participant(&env, challenge_id, &participant)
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
            challenge_id,
            &participant,
            period,
            &Checkin {
                proof_hash: proof_hash.clone(),
                status: CheckinStatus::Pending,
            },
        );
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
        Self::review_checkin(&env, &challenge, &participant, period, true)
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
        Self::review_checkin(&env, &challenge, &participant, period, false)
    }

    fn review_checkin(
        env: &Env,
        challenge: &Challenge,
        participant: &Address,
        period: u32,
        confirm: bool,
    ) -> Result<(), Error> {
        // Confirming/rejecting after end_time but before settlement is
        // allowed: the referee may need to review the final period.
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

        if confirm {
            checkin.status = CheckinStatus::Confirmed;
            save_checkin(env, challenge.id, participant, period, &checkin);
            let mut p = load_participant(env, challenge.id, participant)
                .ok_or(Error::NotParticipant)?;
            p.confirmed_checkins += 1;
            save_participant(env, challenge.id, &p);
            CheckinConfirmed {
                challenge_id: challenge.id,
                participant: participant.clone(),
                period,
                confirmed_checkins: p.confirmed_checkins,
            }
            .publish(env);
        } else {
            checkin.status = CheckinStatus::Rejected;
            save_checkin(env, challenge.id, participant, period, &checkin);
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
    /// confirmed + remaining_periods < required_checkins, where elapsed
    /// periods are fully-ended periods. Also covers now >= end_time with
    /// confirmed < required.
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
        let impossible = p.confirmed_checkins + remaining < challenge.required_checkins;
        let finished_short =
            now >= challenge.end_time && p.confirmed_checkins < challenge.required_checkins;
        if !impossible && !finished_short {
            return Err(Error::CannotMarkFailedYet);
        }

        p.failed = true;
        save_participant(&env, challenge_id, &p);
        ParticipantFailed { challenge_id, participant }.publish(&env);
        Ok(())
    }

    /// Permissionless settlement after end_time. Idempotent: settling an
    /// already-settled challenge succeeds without paying again.
    ///
    /// Split mode: finishers share the pot equally, dust to charity.
    /// Charity mode: finishers get their stake back, the rest to charity.
    /// No finishers: the entire pot goes to charity.
    pub fn settle(env: Env, challenge_id: u64) -> Result<(), Error> {
        let mut challenge = load_challenge(&env, challenge_id)?;
        if challenge.status == Status::Settled {
            return Ok(());
        }
        if challenge.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() < challenge.end_time {
            return Err(Error::SettlementTooEarly);
        }

        // Flip status BEFORE any transfer (checks-effects-interactions).
        challenge.status = Status::Settled;
        save_challenge(&env, &challenge);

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
                    (share, pot - share * finisher_count as i128)
                }
                SettlementMode::Charity => {
                    let back = challenge.stake;
                    (back, pot - back * finisher_count as i128)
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
    /// Idempotent if already cancelled.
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
