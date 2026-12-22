#![cfg(test)]

extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    token, IntoVal,
};

const NOW: u64 = 1_000;
const START: u64 = 2_000;
const PERIOD: u64 = 100;
const NUM_PERIODS: u32 = 3;
const REQUIRED: u32 = 2;
const STAKE: i128 = 20;
const END: u64 = START + PERIOD * NUM_PERIODS as u64; // 2300

struct TestEnv {
    env: Env,
    contract_id: Address,
    asset_id: Address,
    owner: Address,
    creator: Address,
    referee: Address,
    charity: Address,
}

impl TestEnv {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(NOW);

        let owner = Address::generate(&env);
        let charity = Address::generate(&env);
        let admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(admin);
        let asset_id = sac.address();
        let contract_id = env.register(
            ForfeitContract,
            (owner.clone(), charity.clone(), asset_id.clone()),
        );

        Self {
            owner,
            creator: Address::generate(&env),
            referee: Address::generate(&env),
            charity,
            env,
            contract_id,
            asset_id,
        }
    }

    fn client(&self) -> ForfeitContractClient<'_> {
        ForfeitContractClient::new(&self.env, &self.contract_id)
    }

    fn token(&self) -> token::Client<'_> {
        token::Client::new(&self.env, &self.asset_id)
    }

    fn set_time(&self, t: u64) {
        self.env.ledger().set_timestamp(t);
    }

    fn funded(&self, amount: i128) -> Address {
        let addr = Address::generate(&self.env);
        token::StellarAssetClient::new(&self.env, &self.asset_id).mint(&addr, &amount);
        addr
    }

    fn create(&self, mode: SettlementMode) -> u64 {
        self.client().create_challenge(
            &self.creator,
            &self.referee,
            &String::from_str(&self.env, "6am club"),
            &STAKE,
            &START,
            &PERIOD,
            &NUM_PERIODS,
            &REQUIRED,
            &mode,
        )
    }

    fn join(&self, id: u64, who: &Address) {
        self.client().join(&id, who);
    }

    fn claim(&self, id: u64, who: &Address) -> i128 {
        self.client().claim(&id, who)
    }

    fn claim_all(&self, id: u64, who: &[Address]) {
        for addr in who {
            self.claim(id, addr);
        }
    }

    fn proof(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }

    /// Submit + referee-confirm check-ins for `who` in periods
    /// 0..count. Leaves ledger time inside the last confirmed period.
    fn confirm_checkins(&self, id: u64, who: &[Address], count: u32) {
        for period in 0..count {
            self.set_time(START + period as u64 * PERIOD + 10);
            for addr in who {
                let p = self.client().submit_checkin(&id, addr, &self.proof(7));
                assert_eq!(p, period);
                self.client().confirm_checkin(&id, addr, &period);
            }
        }
    }

    fn balance(&self, who: &Address) -> i128 {
        self.token().balance(who)
    }
}

/// try_* client methods return a nested Result; a rejection shows up as an
/// Err at some level. Assert on that without depending on the exact shape.
fn assert_rejected<T: core::fmt::Debug>(res: T) {
    let dbg = std::format!("{:?}", res);
    assert!(dbg.contains("Err"), "expected rejection, got {dbg}");
}

// 1. create -> 4 join -> pot and balances
#[test]
fn create_join_pot_and_balances() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    assert_eq!(id, 1);
    assert_eq!(t.client().challenge_count(), 1);

    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }

    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.pot, 4 * STAKE);
    assert_eq!(ch.participant_count, 4);
    assert_eq!(ch.end_time, END);
    assert_eq!(ch.status, Status::Open);
    assert_eq!(t.client().get_participant_count(&id), 4);
    for p in &players {
        assert_eq!(t.balance(p), 80);
        let part = t.client().get_participant(&id, p).unwrap();
        assert!(part.joined && !part.failed && part.confirmed_checkins == 0);
    }
    assert_eq!(t.balance(&t.contract_id), 80);
    // Unknown participant reads as None (frontend-friendly).
    assert!(t
        .client()
        .get_participant(&id, &Address::generate(&t.env))
        .is_none());
}

// 2. double join rejected
#[test]
fn double_join_rejected() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    t.join(id, &p);
    assert_rejected(t.client().try_join(&id, &p));
    assert_eq!(t.balance(&p), 80);
    assert_eq!(t.client().get_challenge(&id).pot, STAKE);
}

// 3. late join rejected
#[test]
fn late_join_rejected() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    t.set_time(START); // joining closes at start_time
    assert_rejected(t.client().try_join(&id, &p));
    t.set_time(START + 50);
    assert_rejected(t.client().try_join(&id, &p));
    assert_eq!(t.balance(&p), 100);
}

// 4. invalid create params rejected
#[test]
fn invalid_create_params_rejected() {
    let t = TestEnv::new();
    let title = String::from_str(&t.env, "x");
    // stake <= 0
    for bad_stake in [0i128, -5] {
        assert_rejected(t.client().try_create_challenge(
            &t.creator, &t.referee, &title, &bad_stake, &START, &PERIOD,
            &NUM_PERIODS, &REQUIRED, &SettlementMode::Split,
        ));
    }
    // required > num_periods
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &START, &PERIOD, &NUM_PERIODS,
        &(NUM_PERIODS + 1), &SettlementMode::Split,
    ));
    // required == 0, start in the past, period 0. There is no
    // participant cap parameter to reject any more.
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &START, &PERIOD, &NUM_PERIODS,
        &0, &SettlementMode::Split,
    ));
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &NOW, &PERIOD, &NUM_PERIODS,
        &REQUIRED, &SettlementMode::Split,
    ));
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &START, &0, &NUM_PERIODS,
        &REQUIRED, &SettlementMode::Split,
    ));
    assert_eq!(t.client().challenge_count(), 0);
}

// 5a. check-in + confirm increments; duplicate pending/confirmed rejected
#[test]
fn checkin_submit_and_confirm() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    t.join(id, &p);

    // Before start: rejected.
    assert_rejected(t.client().try_submit_checkin(&id, &p, &t.proof(1)));

    t.set_time(START + 10);
    let period = t.client().submit_checkin(&id, &p, &t.proof(1));
    assert_eq!(period, 0);
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Pending);
    assert_eq!(c.proof_hash, t.proof(1));

    // Duplicate while pending: rejected.
    assert_rejected(t.client().try_submit_checkin(&id, &p, &t.proof(2)));

    t.client().confirm_checkin(&id, &p, &0);
    assert_eq!(
        t.client().get_participant(&id, &p).unwrap().confirmed_checkins,
        1
    );
    assert_eq!(
        t.client().get_checkin(&id, &p, &0).unwrap().status,
        CheckinStatus::Confirmed
    );
    // Duplicate after confirm, and re-confirm: rejected.
    assert_rejected(t.client().try_submit_checkin(&id, &p, &t.proof(3)));
    assert_rejected(t.client().try_confirm_checkin(&id, &p, &0));
}

// 5b. non-referee cannot confirm (specific auth mocking, not mock_all)
#[test]
fn non_referee_confirm_rejected() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let attacker = t.funded(100);
    t.join(id, &p);
    t.set_time(START + 10);
    t.client().submit_checkin(&id, &p, &t.proof(1));

    // Only the attacker authorises the confirm call; the contract requires
    // the referee's auth, so this must fail.
    t.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "confirm_checkin",
            args: (id, p.clone(), 0u32).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_rejected(t.client().try_confirm_checkin(&id, &p, &0));
    assert_rejected(t.client().try_reject_checkin(&id, &p, &0));

    // The referee authorising the same call succeeds.
    t.env.mock_auths(&[MockAuth {
        address: &t.referee,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "confirm_checkin",
            args: (id, p.clone(), 0u32).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    t.client().confirm_checkin(&id, &p, &0);

    t.env.mock_all_auths();
    assert_eq!(
        t.client().get_participant(&id, &p).unwrap().confirmed_checkins,
        1
    );
}

// 5c. reject then resubmit in the same period works
#[test]
fn reject_then_resubmit_works() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    t.join(id, &p);
    t.set_time(START + 10);
    t.client().submit_checkin(&id, &p, &t.proof(1));
    t.client().reject_checkin(&id, &p, &0);
    assert_eq!(
        t.client().get_checkin(&id, &p, &0).unwrap().status,
        CheckinStatus::Rejected
    );
    let period = t.client().submit_checkin(&id, &p, &t.proof(2));
    assert_eq!(period, 0);
    t.client().confirm_checkin(&id, &p, &0);
    assert_eq!(
        t.client().get_participant(&id, &p).unwrap().confirmed_checkins,
        1
    );
}

// 6. mark_failed: too early rejected, after missed periods succeeds
#[test]
fn mark_failed_rules() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    // q gets 1 confirmed check-in in period 0; p gets none.
    t.confirm_checkins(id, std::slice::from_ref(&q), 1);

    // Period 1 in progress (1 elapsed, 2 remaining): p can still make 2.
    t.set_time(START + PERIOD + 10);
    assert_rejected(t.client().try_mark_failed(&id, &p));

    // Period 2 in progress (2 elapsed, 1 remaining): p (0+1<2) fails,
    // q (1+1=2) does not.
    t.set_time(START + 2 * PERIOD + 10);
    assert_rejected(t.client().try_mark_failed(&id, &q));
    t.client().mark_failed(&id, &p);
    assert!(t.client().get_participant(&id, &p).unwrap().failed);
    // Already failed: rejected. Failed participant cannot check in.
    assert_rejected(t.client().try_mark_failed(&id, &p));
    assert_rejected(t.client().try_submit_checkin(&id, &p, &t.proof(9)));

    // After end, q finished short (1 < 2): markable.
    t.set_time(END);
    t.client().mark_failed(&id, &q);
    assert!(t.client().get_participant(&id, &q).unwrap().failed);
}

// 7. settle Split: 4 x 20 = 80 pot, 1 fails, 3 finishers claim 26
// each, dust 2 to charity in the settle transaction itself.
#[test]
fn settle_split_mode_with_dust_to_charity() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    t.confirm_checkins(id, &players[..3], REQUIRED);
    // Running counters before settle: 3 guaranteed finishers.
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.finisher_count, 3);
    assert_eq!(ch.failed_count, 0);
    t.set_time(END);
    t.client().mark_failed(&id, &players[3]);
    assert_eq!(t.client().get_challenge(&id).failed_count, 1);
    t.client().settle(&id);

    // Settle paid only the charity dust; finishers pull their share.
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.status, Status::Settled);
    assert_eq!(ch.claim_amount, 26);
    assert_eq!(ch.charity_amount, 2);
    assert!(ch.charity_paid);
    assert_eq!(t.balance(&t.charity), 2); // 80 - 3*26 dust
    assert_eq!(t.balance(&t.contract_id), 78);
    for p in &players[..3] {
        assert_eq!(t.balance(p), 80);
        assert_eq!(t.client().get_claimable(&id, p), 26);
        assert_eq!(t.claim(id, p), 26);
        assert_eq!(t.balance(p), 80 + 26);
    }
    assert_eq!(t.balance(&players[3]), 80);
    assert_eq!(t.balance(&t.contract_id), 0);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.claimed_count, 3);
    assert_eq!(ch.total_claimed + ch.charity_amount, ch.pot);
}

// 8. settle Charity: finishers claim stake back, forfeit to charity
// in the settle transaction itself.
#[test]
fn settle_charity_mode() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Charity);
    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    t.confirm_checkins(id, &players[..3], REQUIRED);
    t.set_time(END);
    t.client().settle(&id);

    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.claim_amount, STAKE);
    assert_eq!(ch.charity_amount, 20);
    assert_eq!(t.balance(&t.charity), 20);
    assert_eq!(t.balance(&t.contract_id), 60);
    t.claim_all(id, &players[..3]);
    for p in &players[..3] {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&players[3]), 80);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 9. settle, nobody finishes: entire pot to charity
#[test]
fn settle_no_finishers_all_to_charity() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    t.set_time(END);
    t.client().settle(&id);
    for p in &players {
        assert_eq!(t.balance(p), 80);
        // Nobody finished, so nobody has anything to claim.
        assert_rejected(t.client().try_claim(&id, p));
    }
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.finisher_count, 0);
    assert_eq!(ch.claim_amount, 0);
    assert_eq!(ch.charity_amount, 80);
    assert_eq!(t.balance(&t.charity), 80);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 10. settle before end rejected; settle twice is idempotent
#[test]
fn settle_timing_and_idempotency() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..2).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    t.confirm_checkins(id, &players, REQUIRED);

    t.set_time(END - 1);
    assert_rejected(t.client().try_settle(&id));

    t.set_time(END);
    t.client().settle(&id);
    // Both finished: pot 40 split 20/20 claimable, nothing paid yet.
    for p in &players {
        assert_eq!(t.balance(p), 80);
    }
    assert_eq!(t.balance(&t.contract_id), 40);
    // Second settle: succeeds, pays nothing again, claims still work.
    t.client().settle(&id);
    for p in &players {
        assert_eq!(t.balance(p), 80);
    }
    t.claim_all(id, &players);
    for p in &players {
        assert_eq!(t.balance(p), 100);
    }
    // A third settle after claims also pays nothing.
    t.client().settle(&id);
    assert_eq!(t.balance(&t.contract_id), 0);
    assert_eq!(t.balance(&t.charity), 0);
}

// 11a. cancel before start: refunds are pull claims; idempotent
#[test]
fn cancel_before_start_refunds_all() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..3).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    assert_eq!(t.balance(&t.contract_id), 60);

    t.client().cancel(&id);
    // Cancel paid nobody; each participant claims their stake back.
    for p in &players {
        assert_eq!(t.balance(p), 80);
        assert_eq!(t.client().get_claimable(&id, p), STAKE);
    }
    assert_eq!(t.balance(&t.contract_id), 60);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.status, Status::Cancelled);
    assert_eq!(ch.pot, 60);
    assert_eq!(ch.claim_amount, STAKE);
    assert_eq!(ch.charity_amount, 0);

    // Idempotent cancel does not disturb pending refund claims.
    t.client().cancel(&id);
    for p in &players {
        assert_eq!(t.claim(id, p), STAKE);
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&t.contract_id), 0);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.claimed_count, 3);
    assert_eq!(ch.total_claimed, ch.pot);

    let late = t.funded(100);
    assert_rejected(t.client().try_join(&id, &late));
    assert_rejected(t.client().try_settle(&id));
}

// 11b. cancel after start rejected
#[test]
fn cancel_after_start_rejected() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    t.join(id, &p);
    t.set_time(START);
    assert_rejected(t.client().try_cancel(&id));
    assert_eq!(t.balance(&t.contract_id), STAKE);
}

// 12. referee cannot join; creator (not referee) can
#[test]
fn referee_cannot_join_creator_can() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    token::StellarAssetClient::new(&t.env, &t.asset_id).mint(&t.referee, &100);
    token::StellarAssetClient::new(&t.env, &t.asset_id).mint(&t.creator, &100);
    assert_rejected(t.client().try_join(&id, &t.referee));
    t.join(id, &t.creator);
    assert_eq!(t.client().get_challenge(&id).participant_count, 1);
    // The creator can also finish and claim like any participant.
    let other = t.funded(100);
    t.join(id, &other);
    t.confirm_checkins(id, std::slice::from_ref(&t.creator), REQUIRED);
    t.set_time(END);
    t.client().settle(&id);
    assert_eq!(t.claim(id, &t.creator), 2 * STAKE);
    assert_eq!(t.balance(&t.creator), 100 - STAKE + 2 * STAKE);
    assert_rejected(t.client().try_claim(&id, &other));
    assert_eq!(t.balance(&t.contract_id), 0);
}

// Extra: there is no participant cap. 75 joins is past the old
// 50-participant cap; the 220-participant simulation below covers
// settle and claims at scale.
#[test]
fn no_participant_cap() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    for _ in 0..75 {
        t.join(id, &t.funded(100));
    }
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.participant_count, 75);
    assert_eq!(ch.pot, 75 * STAKE);
    assert_eq!(t.client().get_participant_count(&id), 75);
}

// 13. charity pool is owner policy: creator, referee and participant
// cannot set it; only the owner can, and rotation is tracked by event.
#[test]
fn charity_wallet_owner_only() {
    let t = TestEnv::new();
    assert_eq!(t.client().get_owner(), t.owner);
    assert_eq!(t.client().get_charity_wallet(), t.charity);

    let attacker_wallet = Address::generate(&t.env);
    let participant = t.funded(100);
    // Creator, referee and a participant each try to hijack the charity
    // wallet with only their own authorization: all must fail.
    for who in [&t.creator, &t.referee] {
        t.env.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &t.contract_id,
                fn_name: "set_charity_wallet",
                args: (attacker_wallet.clone(),).into_val(&t.env),
                sub_invokes: &[],
            },
        }]);
        assert_rejected(t.client().try_set_charity_wallet(&attacker_wallet));
    }
    t.env.mock_auths(&[MockAuth {
        address: &participant,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "set_charity_wallet",
            args: (attacker_wallet.clone(),).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_rejected(t.client().try_set_charity_wallet(&attacker_wallet));
    assert_eq!(t.client().get_charity_wallet(), t.charity);

    // The owner authorizing the same call succeeds.
    let new_wallet = Address::generate(&t.env);
    t.env.mock_auths(&[MockAuth {
        address: &t.owner,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "set_charity_wallet",
            args: (new_wallet.clone(),).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    t.client().set_charity_wallet(&new_wallet);
    t.env.mock_all_auths();
    assert_eq!(t.client().get_charity_wallet(), new_wallet);
}

// 14. settlement pays the project charity wallet current at settle time,
// even if the owner rotated it after the challenge was created.
#[test]
fn settlement_pays_project_charity_wallet() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Charity);
    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    // Owner rotates the charity pool wallet mid-challenge.
    let new_charity = Address::generate(&t.env);
    t.client().set_charity_wallet(&new_charity);

    t.confirm_checkins(id, &players[..3], REQUIRED);
    t.set_time(END);
    t.client().settle(&id);

    // Forfeit went to the project charity wallet current at settle
    // time, not the old one and not to any address a creator,
    // participant or referee picked. Finishers then claim.
    assert_eq!(t.balance(&new_charity), 20);
    assert_eq!(t.balance(&t.charity), 0);
    t.claim_all(id, &players[..3]);
    for p in &players[..3] {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&players[3]), 80);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// ---------------------------------------------------------------------------
// Security audit regression tests
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn create_custom(
    t: &TestEnv,
    stake: i128,
    start: u64,
    period: u64,
    num_periods: u32,
    required: u32,
    mode: SettlementMode,
) -> u64 {
    t.client().create_challenge(
        &t.creator,
        &t.referee,
        &String::from_str(&t.env, "audit"),
        &stake,
        &start,
        &period,
        &num_periods,
        &required,
        &mode,
    )
}

// 15. The asset is fixed at deploy time, not chosen per challenge, and
// a token that does not actually deliver the stake cannot credit a pot.
#[contract]
pub struct FakeToken;

#[contractimpl]
impl FakeToken {
    pub fn transfer(_env: Env, _from: Address, _to: Address, _amount: i128) {}

    pub fn balance(_env: Env, _id: Address) -> i128 {
        0
    }
}

#[test]
fn asset_fixed_at_deploy_fake_token_cannot_credit_pot() {
    let t = TestEnv::new();
    assert_eq!(t.client().get_asset(), t.asset_id);
    let id = t.create(SettlementMode::Split);
    assert_eq!(t.client().get_challenge(&id).asset, t.asset_id);

    // Even if an owner mistakenly deploys against a fake token whose
    // transfer is a no-op, join must reject instead of crediting a pot
    // that settlement would pay out of other challenges' balance.
    let fake_id = t.env.register(FakeToken, ());
    let bad_contract = t.env.register(
        ForfeitContract,
        (t.owner.clone(), t.charity.clone(), fake_id),
    );
    let bad = ForfeitContractClient::new(&t.env, &bad_contract);
    let bad_id = bad.create_challenge(
        &t.creator,
        &t.referee,
        &String::from_str(&t.env, "fake"),
        &STAKE,
        &START,
        &PERIOD,
        &NUM_PERIODS,
        &REQUIRED,
        &SettlementMode::Split,
    );
    let p = Address::generate(&t.env);
    assert_rejected(bad.try_join(&bad_id, &p));
    let ch = bad.get_challenge(&bad_id);
    assert_eq!(ch.pot, 0);
    assert_eq!(ch.participant_count, 0);
}

// 16. Settlement cannot front-run referee review of pending check-ins,
// and a referee who never reviews cannot lock funds past the grace
// period.
#[test]
fn settle_waits_for_pending_review_grace() {
    // Referee reviews during the grace period: settle then succeeds
    // immediately, without waiting out the whole grace period.
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    t.confirm_checkins(id, std::slice::from_ref(&p), REQUIRED);
    for period in 0..REQUIRED {
        t.set_time(START + period as u64 * PERIOD + 10);
        t.client().submit_checkin(&id, &q, &t.proof(3));
    }
    assert_eq!(t.client().get_challenge(&id).pending_checkins, REQUIRED);
    t.set_time(END);
    assert_rejected(t.client().try_settle(&id));
    for period in 0..REQUIRED {
        t.client().confirm_checkin(&id, &q, &period);
    }
    assert_eq!(t.client().get_challenge(&id).pending_checkins, 0);
    t.set_time(END + 10);
    t.client().settle(&id);
    t.claim_all(id, &[p.clone(), q.clone()]);
    assert_eq!(t.balance(&p), 100);
    assert_eq!(t.balance(&q), 100);
    assert_eq!(t.balance(&t.contract_id), 0);

    // Referee never reviews: pending counts as unconfirmed, but only
    // after the grace period ends.
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    t.confirm_checkins(id, std::slice::from_ref(&p), REQUIRED);
    for period in 0..REQUIRED {
        t.set_time(START + period as u64 * PERIOD + 10);
        t.client().submit_checkin(&id, &q, &t.proof(4));
    }
    t.set_time(END + REVIEW_GRACE_SECS - 1);
    assert_rejected(t.client().try_settle(&id));
    // q cannot be marked failed while review could still save them.
    assert_rejected(t.client().try_mark_failed(&id, &q));
    t.set_time(END + REVIEW_GRACE_SECS);
    t.client().settle(&id);
    // q's unreviewed proof never set the finisher flag.
    assert_eq!(t.client().get_challenge(&id).finisher_count, 1);
    assert!(!t.client().get_participant(&id, &q).unwrap().finisher);
    assert_rejected(t.client().try_claim(&id, &q));
    assert_eq!(t.claim(id, &p), 40);
    assert_eq!(t.balance(&p), 80 + 40);
    assert_eq!(t.balance(&q), 80);
    assert_eq!(t.balance(&t.charity), 0);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 17. mark_failed counts pending check-ins as potentially confirmable.
#[test]
fn mark_failed_counts_pending_checkins() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    for period in 0..REQUIRED {
        t.set_time(START + period as u64 * PERIOD + 10);
        t.client().submit_checkin(&id, &p, &t.proof(5));
        t.client().submit_checkin(&id, &q, &t.proof(6));
    }
    // Period 2 in progress: confirmed 0, but 2 pending could still be
    // confirmed, so neither can be marked failed yet.
    t.set_time(START + 2 * PERIOD + 10);
    assert_rejected(t.client().try_mark_failed(&id, &p));
    assert_rejected(t.client().try_mark_failed(&id, &q));

    // Referee rejects p's proof: now failure is mathematically certain.
    t.client().reject_checkin(&id, &p, &0);
    t.client().reject_checkin(&id, &p, &1);
    t.client().mark_failed(&id, &p);
    assert!(t.client().get_participant(&id, &p).unwrap().failed);

    // Referee confirms q's proof: q is a finisher and cannot be failed.
    t.client().confirm_checkin(&id, &q, &0);
    assert!(!t.client().get_participant(&id, &q).unwrap().finisher);
    t.client().confirm_checkin(&id, &q, &1);
    assert!(t.client().get_participant(&id, &q).unwrap().finisher);
    assert_eq!(t.client().get_challenge(&id).finisher_count, 1);
    assert_eq!(t.client().get_challenge(&id).failed_count, 1);
    assert_rejected(t.client().try_mark_failed(&id, &q));
}

// 18. Participants can leave with a full refund before the start, join
// again, and cannot leave once the challenge has started.
#[test]
fn leave_before_start_refunds_and_rejoin() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..3).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    t.client().leave(&id, &players[0]);
    assert_eq!(t.balance(&players[0]), 100);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.pot, 2 * STAKE);
    assert_eq!(ch.participant_count, 2);
    assert_eq!(t.client().get_participant_count(&id), 2);
    assert!(t.client().get_participant(&id, &players[0]).is_none());
    // Leaving twice, and leaving as a non-participant, are rejected.
    assert_rejected(t.client().try_leave(&id, &players[0]));
    assert_rejected(t.client().try_leave(&id, &t.funded(100)));

    // Rejoin, then leave for good; cancel refund claims are only for
    // who remains. The leaver already had their stake back.
    t.join(id, &players[0]);
    assert_eq!(t.client().get_challenge(&id).pot, 3 * STAKE);
    t.client().leave(&id, &players[0]);
    t.client().cancel(&id);
    assert_rejected(t.client().try_claim(&id, &players[0]));
    t.claim_all(id, &players[1..]);
    for p in &players {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&t.contract_id), 0);

    // No leaving after the start.
    let id2 = t.create(SettlementMode::Split);
    let p = t.funded(100);
    t.join(id2, &p);
    t.set_time(START);
    assert_rejected(t.client().try_leave(&id2, &p));
    assert_eq!(t.balance(&t.contract_id), STAKE);
}

// 19. Parameter bounds: periods, duration, start horizon, title
// length and unreviewable referees. There is no participant cap and
// no stake-times-cap overflow check at create time; join checks the
// pot with checked arithmetic instead (see join_pot_overflow).
#[test]
fn create_parameter_bounds() {
    let t = TestEnv::new();
    let title = String::from_str(&t.env, "x");
    let long_title = String::from_str(&t.env, &"x".repeat((MAX_TITLE_LEN + 1) as usize));
    let empty_title = String::from_str(&t.env, "");
    let cases: std::vec::Vec<(Address, Address, String, i128, u64, u64, u32, u32)> =
        std::vec![
            // num_periods above cap
            (t.creator.clone(), t.referee.clone(), title.clone(), STAKE, START, PERIOD, MAX_NUM_PERIODS + 1, 1),
            // duration above cap
            (t.creator.clone(), t.referee.clone(), title.clone(), STAKE, START, MAX_DURATION_SECS + 1, 1, 1),
            // start too far in the future
            (t.creator.clone(), t.referee.clone(), title.clone(), STAKE, NOW + MAX_START_DELAY_SECS + 1, PERIOD, NUM_PERIODS, REQUIRED),
            // title too long, and empty title
            (t.creator.clone(), t.referee.clone(), long_title, STAKE, START, PERIOD, NUM_PERIODS, REQUIRED),
            (t.creator.clone(), t.referee.clone(), empty_title, STAKE, START, PERIOD, NUM_PERIODS, REQUIRED),
            // referee that can never authorise a review
            (t.creator.clone(), t.asset_id.clone(), title.clone(), STAKE, START, PERIOD, NUM_PERIODS, REQUIRED),
            (t.creator.clone(), t.contract_id.clone(), title.clone(), STAKE, START, PERIOD, NUM_PERIODS, REQUIRED),
            // creator that can never cancel or join
            (t.asset_id.clone(), t.referee.clone(), title.clone(), STAKE, START, PERIOD, NUM_PERIODS, REQUIRED),
        ];
    for (creator, referee, title, stake, start, period, num, required) in &cases {
        assert_rejected(t.client().try_create_challenge(
            creator, referee, title, stake, start, period, num, required,
            &SettlementMode::Split,
        ));
    }
    assert_eq!(t.client().challenge_count(), 0);

    // Boundary values are accepted: latest start, most periods within
    // the duration cap, longest title, and a huge stake (the pot is
    // only bounded by checked addition at join time).
    let boundary_title = String::from_str(&t.env, &"x".repeat(MAX_TITLE_LEN as usize));
    let id = t.client().create_challenge(
        &t.creator,
        &t.referee,
        &boundary_title,
        &(i128::MAX / 2),
        &(NOW + MAX_START_DELAY_SECS),
        &20_000,
        &MAX_NUM_PERIODS,
        &MAX_NUM_PERIODS,
        &SettlementMode::Split,
    );
    assert_eq!(id, 1);
}

// 20. Auth matrix: nobody can create, join, check in, leave or cancel
// as somebody else.
#[test]
fn auth_matrix_impersonation_rejected() {
    let t = TestEnv::new();
    let attacker = Address::generate(&t.env);
    let title = String::from_str(&t.env, "6am club");

    t.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "create_challenge",
            args: (
                t.creator.clone(), t.referee.clone(), title.clone(), STAKE, START, PERIOD,
                NUM_PERIODS, REQUIRED, SettlementMode::Split,
            )
                .into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &START, &PERIOD, &NUM_PERIODS, &REQUIRED,
        &SettlementMode::Split,
    ));
    t.env.mock_all_auths();
    let id = t.create(SettlementMode::Split);

    let p = t.funded(100);
    t.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "join",
            args: (id, p.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_rejected(t.client().try_join(&id, &p));
    assert_eq!(t.balance(&p), 100);
    t.env.mock_all_auths();
    t.join(id, &p);

    // Attacker cannot check in as p, leave as p, or cancel as creator.
    t.set_time(START + 10);
    t.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "submit_checkin",
            args: (id, p.clone(), t.proof(1)).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_rejected(t.client().try_submit_checkin(&id, &p, &t.proof(1)));

    let id2 = {
        t.env.mock_all_auths();
        t.set_time(NOW);
        let id2 = t.create(SettlementMode::Split);
        t.join(id2, &p);
        id2
    };
    for (fn_name, args) in [
        ("leave", (id2, p.clone()).into_val(&t.env)),
        ("cancel", (id2,).into_val(&t.env)),
    ] {
        t.env.mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &t.contract_id,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
        if fn_name == "leave" {
            assert_rejected(t.client().try_leave(&id2, &p));
        } else {
            assert_rejected(t.client().try_cancel(&id2));
        }
    }
    t.env.mock_all_auths();
    assert_eq!(t.client().get_challenge(&id2).pot, STAKE);

    // Attacker cannot claim p's refund after cancel either; only p's
    // own authorization can pull it, and it pays p, never the caller.
    t.client().cancel(&id2);
    t.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "claim",
            args: (id2, p.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_rejected(t.client().try_claim(&id2, &p));
    t.env.mock_all_auths();
    let before = t.balance(&p);
    assert_eq!(t.claim(id2, &p), STAKE);
    assert_eq!(t.balance(&p), before + STAKE);
}

// 21. Settled and cancelled challenges are terminal for every
// mutating call except claim() (the pull payment that empties them)
// and the idempotent settle or cancel repeat. Charity rotation
// cannot target the contract or the asset contract.
#[test]
fn settled_and_cancelled_are_terminal() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    t.set_time(START + 10);
    t.client().submit_checkin(&id, &p, &t.proof(1));
    t.set_time(END + REVIEW_GRACE_SECS);
    t.client().settle(&id);
    let settled_balances = (t.balance(&p), t.balance(&q), t.balance(&t.charity));
    assert_rejected(t.client().try_join(&id, &t.funded(100)));
    assert_rejected(t.client().try_submit_checkin(&id, &p, &t.proof(2)));
    assert_rejected(t.client().try_confirm_checkin(&id, &p, &0));
    assert_rejected(t.client().try_reject_checkin(&id, &p, &0));
    assert_rejected(t.client().try_mark_failed(&id, &q));
    assert_rejected(t.client().try_cancel(&id));
    assert_rejected(t.client().try_leave(&id, &p));
    // Nobody finished, so claims pay nobody.
    assert_rejected(t.client().try_claim(&id, &p));
    assert_rejected(t.client().try_claim(&id, &q));
    t.client().settle(&id);
    assert_eq!(
        (t.balance(&p), t.balance(&q), t.balance(&t.charity)),
        settled_balances
    );

    t.set_time(NOW);
    let id2 = t.create(SettlementMode::Split);
    let r = t.funded(100);
    t.join(id2, &r);
    t.client().cancel(&id2);
    assert_rejected(t.client().try_submit_checkin(&id2, &r, &t.proof(1)));
    assert_rejected(t.client().try_confirm_checkin(&id2, &r, &0));
    assert_rejected(t.client().try_mark_failed(&id2, &r));
    assert_rejected(t.client().try_settle(&id2));
    assert_rejected(t.client().try_leave(&id2, &r));
    t.client().cancel(&id2);
    assert_eq!(t.balance(&r), 80);
    assert_eq!(t.claim(id2, &r), STAKE);
    assert_rejected(t.client().try_claim(&id2, &r));
    assert_eq!(t.balance(&r), 100);

    // Charity wallet cannot be this contract or the asset contract.
    assert_rejected(t.client().try_set_charity_wallet(&t.contract_id));
    assert_rejected(t.client().try_set_charity_wallet(&t.asset_id));
    assert_eq!(t.client().get_charity_wallet(), t.charity);
}

// 22. Challenges sharing the contract balance are isolated: settling
// one never touches another challenge's pot, and a direct donation to
// the contract is neither credited nor paid out.
#[test]
fn cross_challenge_isolation_and_donation() {
    let t = TestEnv::new();
    let a = t.create(SettlementMode::Split);
    let b = create_custom(&t, 30, START, PERIOD, NUM_PERIODS, REQUIRED, SettlementMode::Charity);
    let a_players: std::vec::Vec<Address> = (0..2).map(|_| t.funded(100)).collect();
    let b_players: std::vec::Vec<Address> = (0..2).map(|_| t.funded(100)).collect();
    for p in &a_players {
        t.join(a, p);
    }
    for p in &b_players {
        t.join(b, p);
    }
    let donor = t.funded(100);
    t.token().transfer(&donor, &t.contract_id, &5);
    assert_eq!(t.balance(&t.contract_id), 40 + 60 + 5);

    t.confirm_checkins(a, &a_players, REQUIRED);
    t.set_time(END);
    t.client().settle(&a);
    // Claims on challenge A cannot touch challenge B's pot.
    t.claim_all(a, &a_players);
    for p in &a_players {
        assert_eq!(t.balance(p), 100);
    }
    // Challenge B's pot and the donation are untouched.
    assert_eq!(t.balance(&t.contract_id), 60 + 5);
    assert_eq!(t.client().get_challenge(&b).pot, 60);

    t.client().settle(&b);
    for p in &b_players {
        assert_eq!(t.balance(p), 70);
        assert_rejected(t.client().try_claim(&b, p));
    }
    assert_eq!(t.balance(&t.charity), 60);
    // Only the uncredited donation remains, by design.
    assert_eq!(t.balance(&t.contract_id), 5);
}

// 23. Storage TTLs cover the longest possible challenge life.
#[test]
fn ttl_covers_max_challenge_life() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let t = TestEnv::new();
    let id = create_custom(
        &t,
        STAKE,
        NOW + MAX_START_DELAY_SECS,
        MAX_DURATION_SECS,
        1,
        1,
        SettlementMode::Split,
    );
    let p = t.funded(100);
    t.join(id, &p);
    // 30 days to start + 90 days duration + 3 days grace + 14 days
    // buffer = 137 days, about 2,367,360 ledgers at 5 seconds each.
    let expected_min = 137 * 17_280 - 1_000;
    t.env.as_contract(&t.contract_id, || {
        assert!(t.env.storage().instance().get_ttl() >= expected_min);
        assert!(
            t.env
                .storage()
                .persistent()
                .get_ttl(&DataKey::Challenge(id))
                >= expected_min
        );
        assert!(
            t.env
                .storage()
                .persistent()
                .get_ttl(&DataKey::ParticipantIndex(id, 0))
                >= expected_min
        );
        assert!(
            t.env
                .storage()
                .persistent()
                .get_ttl(&DataKey::Participant(id, p.clone()))
                >= expected_min
        );
    });
}

// 24. Zero-participant and single-participant endings.
#[test]
fn zero_and_single_participant_endings() {
    let t = TestEnv::new();
    let empty = t.create(SettlementMode::Split);
    t.set_time(END);
    t.client().settle(&empty);
    assert_eq!(t.client().get_challenge(&empty).status, Status::Settled);
    assert_eq!(t.balance(&t.contract_id), 0);

    t.set_time(NOW);
    let empty2 = t.create(SettlementMode::Split);
    t.client().cancel(&empty2);
    assert_eq!(t.client().get_challenge(&empty2).status, Status::Cancelled);

    // Single participant who finishes gets exactly their stake back in
    // both modes; a single participant who fails forfeits to charity.
    for mode in [SettlementMode::Split, SettlementMode::Charity] {
        t.set_time(NOW);
        let id = t.create(mode);
        let p = t.funded(100);
        t.join(id, &p);
        t.confirm_checkins(id, std::slice::from_ref(&p), REQUIRED);
        t.set_time(END);
        t.client().settle(&id);
        assert_eq!(t.claim(id, &p), STAKE);
        assert_eq!(t.balance(&p), 100);
        assert_eq!(t.balance(&t.contract_id), 0);
    }
    let charity_before = t.balance(&t.charity);
    t.set_time(NOW);
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    t.join(id, &p);
    t.set_time(END);
    t.client().settle(&id);
    assert_rejected(t.client().try_claim(&id, &p));
    assert_eq!(t.balance(&p), 80);
    assert_eq!(t.balance(&t.charity), charity_before + STAKE);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 25. Property-style settlement conservation: for every combination of
// mode, participant count, finisher count and stake, claim payouts
// plus the charity amount paid at settle equal the pot exactly and
// the contract empties.
#[test]
fn settlement_conservation_property() {
    let t = TestEnv::new();
    for mode in [SettlementMode::Split, SettlementMode::Charity] {
        for n in 1..=5u32 {
            for finishers in 0..=n {
                for stake in [1i128, 7] {
                    t.set_time(NOW);
                    let id = create_custom(&t, stake, START, PERIOD, 1, 1, mode);
                    let players: std::vec::Vec<Address> =
                        (0..n).map(|_| t.funded(stake)).collect();
                    for p in &players {
                        t.join(id, p);
                    }
                    let pot = stake * n as i128;
                    assert_eq!(t.balance(&t.contract_id), pot);
                    let charity_before = t.balance(&t.charity);

                    t.set_time(START + 10);
                    for p in &players[..finishers as usize] {
                        t.client().submit_checkin(&id, p, &t.proof(9));
                        t.client().confirm_checkin(&id, p, &0);
                    }
                    t.set_time(START + PERIOD);
                    t.client().settle(&id);

                    let (per_finisher, to_charity) = if finishers == 0 {
                        (0, pot)
                    } else {
                        match mode {
                            SettlementMode::Split => {
                                let share = pot / finishers as i128;
                                (share, pot - share * finishers as i128)
                            }
                            SettlementMode::Charity => {
                                (stake, pot - stake * finishers as i128)
                            }
                        }
                    };
                    assert_eq!(
                        per_finisher * finishers as i128 + to_charity,
                        pot,
                        "conservation: mode {mode:?} n {n} finishers {finishers} stake {stake}"
                    );
                    let ch = t.client().get_challenge(&id);
                    assert_eq!(ch.finisher_count, finishers);
                    assert_eq!(ch.claim_amount, per_finisher);
                    assert_eq!(ch.charity_amount, to_charity);
                    assert!(ch.charity_paid);
                    // Charity was paid by settle itself; finishers
                    // still hold nothing until they claim.
                    assert_eq!(t.balance(&t.charity), charity_before + to_charity);
                    assert_eq!(
                        t.balance(&t.contract_id),
                        per_finisher * finishers as i128
                    );
                    for p in &players[..finishers as usize] {
                        assert_eq!(t.claim(id, p), per_finisher);
                        assert_eq!(t.balance(p), per_finisher);
                        assert_rejected(t.client().try_claim(&id, p));
                    }
                    for p in &players[finishers as usize..] {
                        assert_rejected(t.client().try_claim(&id, p));
                        assert_eq!(t.balance(p), 0);
                    }
                    let ch = t.client().get_challenge(&id);
                    assert_eq!(ch.total_claimed + ch.charity_amount, pot);
                    assert_eq!(t.balance(&t.contract_id), 0);
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Pull payments and unbounded participants
// ---------------------------------------------------------------------------

// 26. claim() rules: not ready while Open, exact amount after settle,
// double claim and non-finisher and non-participant rejected, refund
// claim after cancel.
#[test]
fn claim_rules() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    let outsider = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);

    // Before start and during the challenge: ClaimNotReady.
    assert_rejected(t.client().try_claim(&id, &p));
    assert_eq!(t.client().get_claimable(&id, &p), 0);
    t.confirm_checkins(id, std::slice::from_ref(&p), REQUIRED);
    assert_rejected(t.client().try_claim(&id, &p));

    t.set_time(END);
    // Ended but not settled yet: still not ready.
    assert_rejected(t.client().try_claim(&id, &p));
    t.client().settle(&id);

    // Non-participant and non-finisher: rejected, nothing moves.
    assert_rejected(t.client().try_claim(&id, &outsider));
    assert_rejected(t.client().try_claim(&id, &q));
    assert_eq!(t.client().get_claimable(&id, &q), 0);
    assert_eq!(t.balance(&q), 80);

    // Finisher claims the whole pot exactly once.
    assert_eq!(t.client().get_claimable(&id, &p), 40);
    assert_eq!(t.claim(id, &p), 40);
    assert!(t.client().get_participant(&id, &p).unwrap().claimed);
    assert_eq!(t.client().get_claimable(&id, &p), 0);
    assert_rejected(t.client().try_claim(&id, &p));
    assert_eq!(t.balance(&p), 120);
    assert_eq!(t.balance(&t.contract_id), 0);

    // Cancel path: refund claim exact, double claim rejected.
    t.set_time(NOW);
    let id2 = t.create(SettlementMode::Charity);
    let r = t.funded(100);
    t.join(id2, &r);
    assert_rejected(t.client().try_claim(&id2, &r));
    t.client().cancel(&id2);
    assert_eq!(t.claim(id2, &r), STAKE);
    assert_rejected(t.client().try_claim(&id2, &r));
    assert_eq!(t.balance(&r), 100);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 27. The finisher flag and counter move exactly once, on the confirm
// that reaches required_checkins. Extra confirms do not recount.
#[test]
fn finisher_counted_once() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    // p confirms all 3 periods; required is 2.
    t.confirm_checkins(id, std::slice::from_ref(&p), NUM_PERIODS);
    let part = t.client().get_participant(&id, &p).unwrap();
    assert_eq!(part.confirmed_checkins, 3);
    assert!(part.finisher);
    assert_eq!(t.client().get_challenge(&id).finisher_count, 1);
    t.set_time(END);
    t.client().settle(&id);
    assert_eq!(t.client().get_challenge(&id).finisher_count, 1);
    assert_eq!(t.claim(id, &p), 40);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 28. Pagination reads are bounded and swap-remove on leave keeps the
// enumeration and stored indices exact. Rejoin after leave works.
#[test]
fn pagination_and_leave_swap_remove() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..5).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    let page = |start: u32, limit: u32| t.client().get_participants_page(&id, &start, &limit);
    assert_eq!(page(0, 100).len(), 5);
    assert_eq!(page(0, 2).get(0).unwrap(), players[0]);
    assert_eq!(page(0, 2).get(1).unwrap(), players[1]);
    assert_eq!(page(2, 2).get(0).unwrap(), players[2]);
    assert_eq!(page(4, 2).len(), 1);
    assert_eq!(page(5, 2).len(), 0);
    assert_eq!(page(100, 2).len(), 0);
    assert_eq!(page(0, 0).len(), 0);
    assert_eq!(t.client().get_participant_count(&id), 5);
    // Unknown challenge: typed rejection, not an empty page.
    assert_rejected(t.client().try_get_participants_page(&999, &0, &10));
    assert_rejected(t.client().try_get_participant_count(&999));

    // Leave the participant at index 1: the last participant (index 4)
    // moves into slot 1 and their stored index follows.
    t.client().leave(&id, &players[1]);
    assert_eq!(t.client().get_participant_count(&id), 4);
    let after = page(0, 100);
    assert_eq!(after.get(0).unwrap(), players[0]);
    assert_eq!(after.get(1).unwrap(), players[4]);
    assert_eq!(after.get(2).unwrap(), players[2]);
    assert_eq!(after.get(3).unwrap(), players[3]);
    assert_eq!(t.client().get_participant(&id, &players[4]).unwrap().index, 1);
    assert_eq!(t.client().get_participant(&id, &players[2]).unwrap().index, 2);
    assert!(t.client().get_participant(&id, &players[1]).is_none());

    // Leave the moved participant, then the new last participant.
    t.client().leave(&id, &players[4]);
    let after = page(0, 100);
    assert_eq!(after.len(), 3);
    assert_eq!(after.get(1).unwrap(), players[3]);
    assert_eq!(t.client().get_participant(&id, &players[3]).unwrap().index, 1);
    t.client().leave(&id, &players[2]);
    let after = page(0, 100);
    assert_eq!(after.len(), 2);
    assert_eq!(after.get(0).unwrap(), players[0]);
    assert_eq!(after.get(1).unwrap(), players[3]);

    // Rejoin after leave appends at the end with a fresh index.
    t.join(id, &players[1]);
    let after = page(0, 100);
    assert_eq!(after.len(), 3);
    assert_eq!(after.get(2).unwrap(), players[1]);
    assert_eq!(t.client().get_participant(&id, &players[1]).unwrap().index, 2);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.participant_count, 3);
    assert_eq!(ch.pot, 3 * STAKE);

    // Cancel, then every remaining participant claims a refund; the
    // two who left already have their stake and cannot claim.
    t.client().cancel(&id);
    assert_rejected(t.client().try_claim(&id, &players[4]));
    assert_rejected(t.client().try_claim(&id, &players[2]));
    for p in [&players[0], &players[3], &players[1]] {
        assert_eq!(t.claim(id, p), STAKE);
    }
    for p in &players {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 29. With no participant cap, the pot bound is checked addition at
// join: the join that would overflow i128 is rejected and moves
// nothing.
#[test]
fn join_pot_overflow_rejected() {
    let t = TestEnv::new();
    let stake = i128::MAX / 2 + 1;
    let id = create_custom(&t, stake, START, PERIOD, NUM_PERIODS, REQUIRED, SettlementMode::Split);
    let p = t.funded(stake);
    let q = t.funded(stake);
    t.join(id, &p);
    assert_eq!(t.client().get_challenge(&id).pot, stake);
    assert_rejected(t.client().try_join(&id, &q));
    assert_eq!(t.balance(&q), stake);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.pot, stake);
    assert_eq!(ch.participant_count, 1);
    assert!(t.client().get_participant(&id, &q).is_none());
}

// 30. Large simulation: 220 participants (past the old 50 cap),
// 150 finishers, O(1) settle, exact pull claims, bounded pages.
#[test]
fn large_challenge_220_participants() {
    let t = TestEnv::new();
    // One period, one required check-in, stake 10: pot 2200, split
    // share 2200 / 150 = 14, dust 2200 - 2100 = 100 to charity.
    let id = create_custom(&t, 10, START, PERIOD, 1, 1, SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..220).map(|_| t.funded(10)).collect();
    for p in &players {
        t.join(id, p);
    }
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.participant_count, 220);
    assert_eq!(ch.pot, 2200);
    assert_eq!(t.balance(&t.contract_id), 2200);

    // Pages are capped at 100 entries per read however large the
    // requested limit is.
    assert_eq!(t.client().get_participants_page(&id, &0, &1000).len(), 100);
    assert_eq!(t.client().get_participants_page(&id, &100, &1000).len(), 100);
    assert_eq!(t.client().get_participants_page(&id, &200, &1000).len(), 20);
    assert_eq!(
        t.client().get_participants_page(&id, &219, &10).get(0).unwrap(),
        players[219]
    );

    // First 150 check in and are confirmed; the other 70 do nothing.
    t.set_time(START + 10);
    for p in &players[..150] {
        t.client().submit_checkin(&id, p, &t.proof(7));
        t.client().confirm_checkin(&id, p, &0);
    }
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.finisher_count, 150);
    assert_eq!(ch.pending_checkins, 0);

    t.set_time(START + PERIOD);
    // Claim before settle is rejected even for a finisher.
    assert_rejected(t.client().try_claim(&id, &players[0]));
    t.client().settle(&id);

    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.status, Status::Settled);
    assert_eq!(ch.finisher_count, 150);
    assert_eq!(ch.claim_amount, 14);
    assert_eq!(ch.charity_amount, 100);
    assert!(ch.charity_paid);
    // Charity dust was paid by settle; claims are still in the pot.
    assert_eq!(t.balance(&t.charity), 100);
    assert_eq!(t.balance(&t.contract_id), 2100);

    for p in &players[..150] {
        assert_eq!(t.claim(id, p), 14);
        assert_eq!(t.balance(p), 14);
    }
    // Double claim and non-finisher claim are rejected at scale too.
    assert_rejected(t.client().try_claim(&id, &players[0]));
    assert_rejected(t.client().try_claim(&id, &players[219]));
    for p in &players[150..] {
        assert_eq!(t.balance(p), 0);
    }
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.claimed_count, 150);
    assert_eq!(ch.total_claimed, 2100);
    assert_eq!(ch.total_claimed + ch.charity_amount, ch.pot);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// ---------------------------------------------------------------------------
// Dispute reopen: participants flag confirmed proof, referee re-reviews
// ---------------------------------------------------------------------------

/// Exact counter check for dispute paths: participant confirmed and
/// pending counts and finisher flag, plus challenge pending and
/// finisher counters.
#[allow(clippy::too_many_arguments)]
fn assert_counters(
    t: &TestEnv,
    id: u64,
    who: &Address,
    confirmed: u32,
    pending: u32,
    finisher: bool,
    challenge_pending: u32,
    finisher_count: u32,
) {
    let part = t.client().get_participant(&id, who).unwrap();
    assert_eq!(part.confirmed_checkins, confirmed, "confirmed_checkins");
    assert_eq!(part.pending_checkins, pending, "participant pending");
    assert_eq!(part.finisher, finisher, "finisher flag");
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.pending_checkins, challenge_pending, "challenge pending");
    assert_eq!(ch.finisher_count, finisher_count, "finisher_count");
}

// 31. Two participants: threshold is 1, so the only other participant
// reopens a confirmed check-in with a single flag. Own proof,
// non-participant and referee flags are rejected, as are flags on
// pending or rejected check-ins. Further flags while Disputed are
// rejected, and a referee uphold is final for that proof.
#[test]
fn dispute_flag_rules_two_participants() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    assert_eq!(t.client().get_dispute_threshold(&id), 1);

    t.set_time(START + 10);
    t.client().submit_checkin(&id, &p, &t.proof(1));
    t.client().confirm_checkin(&id, &p, &0);
    t.client().submit_checkin(&id, &q, &t.proof(2));

    // Pending proof cannot be flagged; neither can rejected proof.
    assert_rejected(t.client().try_dispute_checkin(&id, &q, &0, &p));
    t.client().reject_checkin(&id, &q, &0);
    assert_rejected(t.client().try_dispute_checkin(&id, &q, &0, &p));

    // Own proof, outsider, referee, bad period, missing check-in.
    let outsider = t.funded(100);
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &0, &p));
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &0, &outsider));
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &0, &t.referee));
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &NUM_PERIODS, &q));
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &1, &q));
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Confirmed);
    assert_eq!(c.dispute_flags, 0);
    assert_counters(&t, id, &p, 1, 0, false, 0, 0);

    // The single flag reaches the threshold and reopens the check-in:
    // confirmed becomes pending.
    assert_eq!(t.client().dispute_checkin(&id, &p, &0, &q), 1);
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Disputed);
    assert_eq!(c.dispute_flags, 1);
    assert_counters(&t, id, &p, 0, 1, false, 1, 0);

    // Further flags while Disputed are rejected and change nothing.
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &0, &q));
    assert_eq!(t.client().get_checkin(&id, &p, &0).unwrap().dispute_flags, 1);
    assert_counters(&t, id, &p, 0, 1, false, 1, 0);

    // Referee upholds: confirmed count restored, flag count kept.
    t.client().confirm_checkin(&id, &p, &0);
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Confirmed);
    assert_eq!(c.dispute_flags, 1);
    assert_counters(&t, id, &p, 1, 0, false, 0, 0);

    // An upheld proof cannot be flagged again.
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &0, &q));
    assert_counters(&t, id, &p, 1, 0, false, 0, 0);
}

// 32. Four participants: threshold is 2. One flag is recorded with no
// counter change and the same wallet cannot flag twice; the second
// distinct flag reopens, drops the finisher, and a referee uphold
// restores the finisher exactly.
#[test]
fn dispute_threshold_below_then_reopen_uphold_restores_finisher() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    assert_eq!(t.client().get_dispute_threshold(&id), 2);
    let p = &players[0];
    t.confirm_checkins(id, std::slice::from_ref(p), REQUIRED);
    assert_counters(&t, id, p, 2, 0, true, 0, 1);

    // First flag: below threshold, still Confirmed, counters exact.
    assert_eq!(t.client().dispute_checkin(&id, p, &1, &players[1]), 1);
    let c = t.client().get_checkin(&id, p, &1).unwrap();
    assert_eq!(c.status, CheckinStatus::Confirmed);
    assert_eq!(c.dispute_flags, 1);
    assert_counters(&t, id, p, 2, 0, true, 0, 1);

    // One flag per wallet per proof.
    assert_rejected(t.client().try_dispute_checkin(&id, p, &1, &players[1]));
    assert_eq!(t.client().get_checkin(&id, p, &1).unwrap().dispute_flags, 1);
    assert_counters(&t, id, p, 2, 0, true, 0, 1);

    // Second distinct flag reaches the threshold and reopens. The
    // confirmed count drops below required, so the finisher flag and
    // finisher_count drop with it.
    assert_eq!(t.client().dispute_checkin(&id, p, &1, &players[2]), 2);
    let c = t.client().get_checkin(&id, p, &1).unwrap();
    assert_eq!(c.status, CheckinStatus::Disputed);
    assert_eq!(c.dispute_flags, 2);
    assert_counters(&t, id, p, 1, 1, false, 1, 0);

    // A fourth participant cannot add flags while Disputed.
    assert_rejected(t.client().try_dispute_checkin(&id, p, &1, &players[3]));
    assert_eq!(t.client().get_checkin(&id, p, &1).unwrap().dispute_flags, 2);
    assert_counters(&t, id, p, 1, 1, false, 1, 0);

    // Referee upholds: finisher restored exactly, flags kept, and no
    // participant can flag the upheld proof again.
    t.client().confirm_checkin(&id, p, &1);
    let c = t.client().get_checkin(&id, p, &1).unwrap();
    assert_eq!(c.status, CheckinStatus::Confirmed);
    assert_eq!(c.dispute_flags, 2);
    assert_counters(&t, id, p, 2, 0, true, 0, 1);
    assert_rejected(t.client().try_dispute_checkin(&id, p, &1, &players[3]));
    assert_rejected(t.client().try_dispute_checkin(&id, p, &1, &players[1]));

    // Sole finisher claims the whole pot; settled challenges reject
    // further flags.
    t.set_time(END);
    t.client().settle(&id);
    assert_eq!(t.claim(id, p), 4 * STAKE);
    assert_eq!(t.balance(p), 80 + 4 * STAKE);
    assert_eq!(t.balance(&t.contract_id), 0);
    assert_eq!(t.balance(&t.charity), 0);
    assert_rejected(t.client().try_dispute_checkin(&id, p, &0, &players[1]));
}

// 33. A disputed check-in counts as pending for settlement: settle is
// blocked for the review grace period, mark_failed cannot use the
// disputed count against the participant, an unreviewed dispute
// counts as unconfirmed after the grace period, and a referee uphold
// during the grace period unblocks settlement at once. Flagging after
// end_time but before settlement is allowed.
#[test]
fn dispute_reopen_blocks_settle_for_grace() {
    // Referee never re-reviews: disputed proof counts as unconfirmed
    // only after the grace period, and the pot goes to charity.
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    t.confirm_checkins(id, std::slice::from_ref(&p), REQUIRED);
    assert_counters(&t, id, &p, 2, 0, true, 0, 1);
    assert_eq!(t.client().dispute_checkin(&id, &p, &1, &q), 1);
    assert_counters(&t, id, &p, 1, 1, false, 1, 0);

    t.set_time(END);
    // Confirmed 1 plus disputed pending 1 could still reach required
    // 2 on uphold, so p cannot be marked failed, and settlement waits.
    assert_rejected(t.client().try_mark_failed(&id, &p));
    assert_rejected(t.client().try_settle(&id));
    t.set_time(END + REVIEW_GRACE_SECS - 1);
    assert_rejected(t.client().try_settle(&id));
    t.set_time(END + REVIEW_GRACE_SECS);
    t.client().settle(&id);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.finisher_count, 0);
    assert_eq!(ch.claim_amount, 0);
    assert_eq!(ch.charity_amount, 2 * STAKE);
    assert_rejected(t.client().try_claim(&id, &p));
    assert_rejected(t.client().try_claim(&id, &q));
    assert_eq!(t.balance(&p), 80);
    assert_eq!(t.balance(&q), 80);
    assert_eq!(t.balance(&t.charity), 2 * STAKE);
    assert_eq!(t.balance(&t.contract_id), 0);

    // Flagged after end_time, upheld during the grace period:
    // settlement then succeeds without waiting out the grace period.
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    t.confirm_checkins(id, std::slice::from_ref(&p), REQUIRED);
    t.set_time(END);
    assert_eq!(t.client().dispute_checkin(&id, &p, &1, &q), 1);
    assert_counters(&t, id, &p, 1, 1, false, 1, 0);
    assert_rejected(t.client().try_settle(&id));
    t.client().confirm_checkin(&id, &p, &1);
    assert_counters(&t, id, &p, 2, 0, true, 0, 1);
    t.set_time(END + 10);
    t.client().settle(&id);
    assert_eq!(t.claim(id, &p), 2 * STAKE);
    assert_eq!(t.balance(&p), 80 + 2 * STAKE);
    assert_eq!(t.balance(&q), 80);
    assert_eq!(t.balance(&t.charity), 0);
    assert_eq!(t.balance(&t.contract_id), 0);
}

// 34. Referee overturns a dispute: rejection is final for that proof,
// the confirmed count is not decremented twice, the participant
// resubmits in the same period with zero flags, and the same wallet
// that flagged the rejected proof may flag the new proof. Resubmitting
// the identical hash cannot be re-flagged by the same wallet.
#[test]
fn dispute_overturn_reject_resubmit_and_reflag_new_proof() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);

    t.set_time(START + 10);
    t.client().submit_checkin(&id, &p, &t.proof(1));
    t.client().confirm_checkin(&id, &p, &0);
    assert_counters(&t, id, &p, 1, 0, false, 0, 0);
    assert_eq!(t.client().dispute_checkin(&id, &p, &0, &q), 1);
    assert_counters(&t, id, &p, 0, 1, false, 1, 0);

    // No resubmission while the dispute is awaiting re-review.
    assert_rejected(t.client().try_submit_checkin(&id, &p, &t.proof(9)));

    // Overturn: rejected, pending cleared, confirmed stays at 0. It
    // was already decremented when the dispute reopened the check-in.
    t.client().reject_checkin(&id, &p, &0);
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Rejected);
    assert_eq!(c.dispute_flags, 1);
    assert_counters(&t, id, &p, 0, 0, false, 0, 0);

    // Resubmit a new proof in the same period: pending, zero flags.
    assert_eq!(t.client().submit_checkin(&id, &p, &t.proof(2)), 0);
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Pending);
    assert_eq!(c.proof_hash, t.proof(2));
    assert_eq!(c.dispute_flags, 0);
    assert_counters(&t, id, &p, 0, 1, false, 1, 0);
    t.client().confirm_checkin(&id, &p, &0);
    assert_counters(&t, id, &p, 1, 0, false, 0, 0);

    // The same wallet may flag the new proof, reopening it again.
    assert_eq!(t.client().dispute_checkin(&id, &p, &0, &q), 1);
    assert_eq!(
        t.client().get_checkin(&id, &p, &0).unwrap().status,
        CheckinStatus::Disputed
    );
    assert_counters(&t, id, &p, 0, 1, false, 1, 0);
    t.client().confirm_checkin(&id, &p, &0);
    assert_counters(&t, id, &p, 1, 0, false, 0, 0);

    // Finish normally in period 1 and claim the pot.
    t.set_time(START + PERIOD + 10);
    t.client().submit_checkin(&id, &p, &t.proof(3));
    t.client().confirm_checkin(&id, &p, &1);
    assert_counters(&t, id, &p, 2, 0, true, 0, 1);
    t.set_time(END);
    t.client().settle(&id);
    assert_eq!(t.claim(id, &p), 2 * STAKE);
    assert_eq!(t.balance(&p), 80 + 2 * STAKE);
    assert_eq!(t.balance(&t.contract_id), 0);

    // Identical hash resubmitted after an overturn: the wallet that
    // already flagged that exact proof cannot flag it again.
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    t.join(id, &p);
    t.join(id, &q);
    t.set_time(START + 10);
    t.client().submit_checkin(&id, &p, &t.proof(1));
    t.client().confirm_checkin(&id, &p, &0);
    assert_eq!(t.client().dispute_checkin(&id, &p, &0, &q), 1);
    t.client().reject_checkin(&id, &p, &0);
    assert_eq!(t.client().submit_checkin(&id, &p, &t.proof(1)), 0);
    t.client().confirm_checkin(&id, &p, &0);
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &0, &q));
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Confirmed);
    assert_eq!(c.dispute_flags, 0);
    assert_counters(&t, id, &p, 1, 0, false, 0, 0);
}

// 35. Threshold formula: 1 up to 2 participants, then a tenth rounded
// up, at least 2, at most 10, capped at participant_count - 1.
#[test]
fn dispute_threshold_formula() {
    for (participants, expected) in [
        (1u32, 1u32),
        (2, 1),
        (3, 2),
        (4, 2),
        (10, 2),
        (20, 2),
        (21, 3),
        (30, 3),
        (31, 4),
        (90, 9),
        (91, 10),
        (100, 10),
        (101, 10),
        (1_000, 10),
        (u32::MAX, 10),
    ] {
        assert_eq!(
            dispute_threshold(participants),
            expected,
            "participants {participants}"
        );
    }
}

// 36. Counter exactness across two simultaneous disputes of one
// participant who confirmed more than required: the finisher flag
// only drops when the confirmed count falls below required, an uphold
// restores it, and an overturn does not decrement confirmed twice.
#[test]
fn dispute_counters_exact_multiple_disputes() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    let p = &players[0];
    // Confirms all 3 periods; required is 2.
    t.confirm_checkins(id, std::slice::from_ref(p), NUM_PERIODS);
    assert_counters(&t, id, p, 3, 0, true, 0, 1);

    // Dispute period 2: confirmed 3 to 2, still at required, so the
    // finisher flag and count stay.
    assert_eq!(t.client().dispute_checkin(&id, p, &2, &players[1]), 1);
    assert_counters(&t, id, p, 3, 0, true, 0, 1);
    assert_eq!(t.client().dispute_checkin(&id, p, &2, &players[2]), 2);
    assert_eq!(
        t.client().get_checkin(&id, p, &2).unwrap().status,
        CheckinStatus::Disputed
    );
    assert_counters(&t, id, p, 2, 1, true, 1, 1);

    // The same wallets may flag a different period. Disputing period
    // 1 drops confirmed below required: finisher flag and count drop.
    assert_eq!(t.client().dispute_checkin(&id, p, &1, &players[1]), 1);
    assert_counters(&t, id, p, 2, 1, true, 1, 1);
    assert_eq!(t.client().dispute_checkin(&id, p, &1, &players[2]), 2);
    assert_counters(&t, id, p, 1, 2, false, 2, 0);

    // Uphold period 1: confirmed back to required, finisher restored.
    t.client().confirm_checkin(&id, p, &1);
    let c = t.client().get_checkin(&id, p, &1).unwrap();
    assert_eq!(c.status, CheckinStatus::Confirmed);
    assert_eq!(c.dispute_flags, 2);
    assert_counters(&t, id, p, 2, 1, true, 1, 1);

    // Overturn period 2: pending clears, confirmed stays at 2.
    t.client().reject_checkin(&id, p, &2);
    let c = t.client().get_checkin(&id, p, &2).unwrap();
    assert_eq!(c.status, CheckinStatus::Rejected);
    assert_eq!(c.dispute_flags, 2);
    assert_counters(&t, id, p, 2, 0, true, 0, 1);

    t.set_time(END);
    t.client().settle(&id);
    assert_eq!(t.claim(id, p), 4 * STAKE);
    assert_eq!(t.balance(&t.contract_id), 0);
    assert_eq!(t.balance(&t.charity), 0);
}

// 37. dispute_checkin requires the disputer's own authorization:
// nobody can flag in another participant's name.
#[test]
fn dispute_requires_disputer_auth() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let p = t.funded(100);
    let q = t.funded(100);
    let attacker = Address::generate(&t.env);
    t.join(id, &p);
    t.join(id, &q);
    t.set_time(START + 10);
    t.client().submit_checkin(&id, &p, &t.proof(1));
    t.client().confirm_checkin(&id, &p, &0);

    t.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "dispute_checkin",
            args: (id, p.clone(), 0u32, q.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_rejected(t.client().try_dispute_checkin(&id, &p, &0, &q));
    let c = t.client().get_checkin(&id, &p, &0).unwrap();
    assert_eq!(c.status, CheckinStatus::Confirmed);
    assert_eq!(c.dispute_flags, 0);

    // The disputer authorizing the same call succeeds.
    t.env.mock_auths(&[MockAuth {
        address: &q,
        invoke: &MockAuthInvoke {
            contract: &t.contract_id,
            fn_name: "dispute_checkin",
            args: (id, p.clone(), 0u32, q.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    assert_eq!(t.client().dispute_checkin(&id, &p, &0, &q), 1);
    t.env.mock_all_auths();
    assert_eq!(
        t.client().get_checkin(&id, &p, &0).unwrap().status,
        CheckinStatus::Disputed
    );
    assert_counters(&t, id, &p, 0, 1, false, 1, 0);
}

// 38. Flags below the threshold do not block settlement: the check-in
// stays confirmed, the finisher stands, and settle at end_time pays
// out as if the flag was never recorded, apart from the flag count.
#[test]
fn dispute_below_threshold_does_not_block_settle() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..3).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    assert_eq!(t.client().get_dispute_threshold(&id), 2);
    let p = &players[0];
    t.confirm_checkins(id, std::slice::from_ref(p), REQUIRED);
    assert_eq!(t.client().dispute_checkin(&id, p, &1, &players[1]), 1);
    assert_counters(&t, id, p, 2, 0, true, 0, 1);

    t.set_time(END);
    t.client().settle(&id);
    assert_eq!(t.claim(id, p), 3 * STAKE);
    assert_eq!(t.balance(p), 80 + 3 * STAKE);
    assert_eq!(t.balance(&t.contract_id), 0);
    assert_eq!(t.balance(&t.charity), 0);
}
