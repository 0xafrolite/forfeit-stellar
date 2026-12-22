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
        let contract_id = env.register(ForfeitContract, (owner.clone(), charity.clone()));
        let admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(admin);
        let asset_id = sac.address();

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
            &self.asset_id,
            &START,
            &PERIOD,
            &NUM_PERIODS,
            &REQUIRED,
            &10,
            &mode,
        )
    }

    fn join(&self, id: u64, who: &Address) {
        self.client().join(&id, who);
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
    assert_eq!(t.client().get_participants(&id).len(), 4);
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
            &t.creator, &t.referee, &title, &bad_stake, &t.asset_id, &START, &PERIOD,
            &NUM_PERIODS, &REQUIRED, &10, &SettlementMode::Split,
        ));
    }
    // required > num_periods
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &t.asset_id, &START, &PERIOD, &NUM_PERIODS,
        &(NUM_PERIODS + 1), &10, &SettlementMode::Split,
    ));
    // required == 0, max_participants < 2, start in the past, period 0
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &t.asset_id, &START, &PERIOD, &NUM_PERIODS,
        &0, &10, &SettlementMode::Split,
    ));
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &t.asset_id, &START, &PERIOD, &NUM_PERIODS,
        &REQUIRED, &1, &SettlementMode::Split,
    ));
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &t.asset_id, &NOW, &PERIOD, &NUM_PERIODS,
        &REQUIRED, &10, &SettlementMode::Split,
    ));
    assert_rejected(t.client().try_create_challenge(
        &t.creator, &t.referee, &title, &STAKE, &t.asset_id, &START, &0, &NUM_PERIODS,
        &REQUIRED, &10, &SettlementMode::Split,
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

// 7. settle Split: 4 x 20 = 80 pot, 1 fails, 3 finishers get 26, dust 2
#[test]
fn settle_split_mode_with_dust_to_charity() {
    let t = TestEnv::new();
    let id = t.create(SettlementMode::Split);
    let players: std::vec::Vec<Address> = (0..4).map(|_| t.funded(100)).collect();
    for p in &players {
        t.join(id, p);
    }
    t.confirm_checkins(id, &players[..3], REQUIRED);
    t.set_time(END);
    t.client().mark_failed(&id, &players[3]);
    t.client().settle(&id);

    for p in &players[..3] {
        assert_eq!(t.balance(p), 80 + 26);
    }
    assert_eq!(t.balance(&players[3]), 80);
    assert_eq!(t.balance(&t.charity), 2); // 80 - 3*26 dust
    assert_eq!(t.balance(&t.contract_id), 0);
    assert_eq!(t.client().get_challenge(&id).status, Status::Settled);
}

// 8. settle Charity: finishers get stake back, forfeit to charity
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

    for p in &players[..3] {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&players[3]), 80);
    assert_eq!(t.balance(&t.charity), 20);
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
    }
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
    // Both finished: pot 40 split 20/20, back to 100 each.
    for p in &players {
        assert_eq!(t.balance(p), 100);
    }
    // Second settle: succeeds, pays nothing again.
    t.client().settle(&id);
    for p in &players {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&t.contract_id), 0);
    assert_eq!(t.balance(&t.charity), 0);
}

// 11a. cancel before start refunds everyone; idempotent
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
    for p in &players {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&t.contract_id), 0);
    let ch = t.client().get_challenge(&id);
    assert_eq!(ch.status, Status::Cancelled);
    assert_eq!(ch.pot, 0);

    // Idempotent, and no joining a cancelled challenge.
    t.client().cancel(&id);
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
}

// Extra: capacity limit
#[test]
fn challenge_full_rejected() {
    let t = TestEnv::new();
    let id = t.client().create_challenge(
        &t.creator,
        &t.referee,
        &String::from_str(&t.env, "tiny"),
        &STAKE,
        &t.asset_id,
        &START,
        &PERIOD,
        &NUM_PERIODS,
        &REQUIRED,
        &2,
        &SettlementMode::Split,
    );
    t.join(id, &t.funded(100));
    t.join(id, &t.funded(100));
    let third = t.funded(100);
    assert_rejected(t.client().try_join(&id, &third));
    assert_eq!(t.balance(&third), 100);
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

    for p in &players[..3] {
        assert_eq!(t.balance(p), 100);
    }
    assert_eq!(t.balance(&players[3]), 80);
    // Forfeit went to the project charity wallet, not the old one and
    // not to any address a creator, participant or referee picked.
    assert_eq!(t.balance(&new_charity), 20);
    assert_eq!(t.balance(&t.charity), 0);
    assert_eq!(t.balance(&t.contract_id), 0);
}
