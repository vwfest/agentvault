#![cfg(test)]

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env,
};

fn setup() -> (Env, AgentVaultClient<'static>, Address, Address, TokenClient<'static>, StellarAssetClient<'static>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
        li.sequence_number = 100;
    });

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_addr = sac.address();
    let token = TokenClient::new(&env, &token_addr);
    let token_admin = StellarAssetClient::new(&env, &token_addr);

    let contract_id = env.register(AgentVault, ());
    let client = AgentVaultClient::new(&env, &contract_id);
    (env, client, admin, token_addr, token, token_admin)
}

fn hash(env: &Env, tag: u8) -> BytesN<32> {
    BytesN::from_array(env, &[tag; 32])
}

fn commit_for(
    _env: &Env,
    client: &AgentVaultClient,
    auction_id: u64,
    bidder: &Address,
    amount: i128,
    nonce: &BytesN<32>,
    role: soroban_sdk::Symbol,
) -> BytesN<32> {
    client.compute_commitment(&auction_id, bidder, &amount, nonce, &role)
}

#[test]
fn create_escrows_budget_and_assigns_ids() {
    let (env, client, _admin, token_addr, token, token_admin) = setup();
    let poster = Address::generate(&env);
    token_admin.mint(&poster, &1_000_0000000);

    let id = client.create_auction(
        &poster,
        &token_addr,
        &500_0000000,
        &2_000,
        &3_000,
        &hash(&env, 7),
    );
    assert_eq!(id, 1);
    assert_eq!(token.balance(&poster), 500_0000000);
    assert_eq!(token.balance(&client.address), 500_0000000);

    let auction = client.get_auction(&id);
    assert_eq!(auction.poster, poster);
    assert_eq!(auction.max_budget, 500_0000000);
    assert_eq!(auction.status, AuctionStatus::Open);
    assert_eq!(client.next_auction_id(), 2);
}

#[test]
fn sealed_bid_reveal_and_lowest_bid_clears() {
    let (env, client, _admin, token_addr, token, token_admin) = setup();
    let poster = Address::generate(&env);
    let designer = Address::generate(&env);
    let coder = Address::generate(&env);
    let writer = Address::generate(&env);
    token_admin.mint(&poster, &1_000_0000000);

    let budget = 100_0000000i128;
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 1));

    let n1 = hash(&env, 11);
    let n2 = hash(&env, 12);
    let n3 = hash(&env, 13);
    let designer_role = symbol_short!("designer");
    let coder_role = symbol_short!("coder");
    let writer_role = symbol_short!("writer");

    let c1 = commit_for(&env, &client, id, &designer, 80_0000000, &n1, designer_role.clone());
    let c2 = commit_for(&env, &client, id, &coder, 55_0000000, &n2, coder_role.clone());
    let c3 = commit_for(&env, &client, id, &writer, 70_0000000, &n3, writer_role.clone());

    client.submit_sealed_bid(&id, &designer, &c1, &Bytes::from_slice(&env, b"enc-d"), &hash(&env, 21), &hash(&env, 31));
    client.submit_sealed_bid(&id, &coder, &c2, &Bytes::from_slice(&env, b"enc-c"), &hash(&env, 22), &hash(&env, 32));
    client.submit_sealed_bid(&id, &writer, &c3, &Bytes::from_slice(&env, b"enc-w"), &hash(&env, 23), &hash(&env, 33));

    assert_eq!(client.get_bidders(&id).len(), 3);
    let sealed = client.get_bid(&id, &coder);
    assert!(!sealed.revealed);
    assert_eq!(sealed.bid_commitment, c2);

    env.ledger().with_mut(|li| li.timestamp = 2_000);
    client.reveal_bid(&id, &designer, &80_0000000, &n1, &designer_role);
    client.reveal_bid(&id, &coder, &55_0000000, &n2, &coder_role);
    client.reveal_bid(&id, &writer, &70_0000000, &n3, &writer_role);

    env.ledger().with_mut(|li| li.timestamp = 3_000);
    client.clear_auction(&id);

    let auction = client.get_auction(&id);
    assert_eq!(auction.status, AuctionStatus::Cleared);
    assert_eq!(auction.winner, Some(coder.clone()));
    assert_eq!(auction.winning_bid, 55_0000000);
    assert_eq!(token.balance(&coder), 55_0000000);
    assert_eq!(token.balance(&poster), 1_000_0000000 - budget + 45_0000000);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn zero_reveal_cancels_and_refunds_poster() {
    let (env, client, _admin, token_addr, token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &200_0000000);

    let id = client.create_auction(&poster, &token_addr, &80_0000000, &2_000, &3_000, &hash(&env, 2));
    let nonce = hash(&env, 9);
    let role = symbol_short!("coder");
    let commitment = commit_for(&env, &client, id, &bidder, 40_0000000, &nonce, role);
    client.submit_sealed_bid(
        &id,
        &bidder,
        &commitment,
        &Bytes::from_slice(&env, b"sealed"),
        &hash(&env, 4),
        &hash(&env, 5),
    );

    env.ledger().with_mut(|li| li.timestamp = 3_000);
    client.clear_auction(&id);

    let auction = client.get_auction(&id);
    assert_eq!(auction.status, AuctionStatus::Cancelled);
    assert_eq!(token.balance(&poster), 200_0000000);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn rejects_late_commit_and_early_reveal() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    let id = client.create_auction(&poster, &token_addr, &50_0000000, &2_000, &3_000, &hash(&env, 3));

    let nonce = hash(&env, 8);
    let role = symbol_short!("coder");
    let commitment = commit_for(&env, &client, id, &bidder, 10_0000000, &nonce, role.clone());
    client.submit_sealed_bid(
        &id,
        &bidder,
        &commitment,
        &Bytes::from_slice(&env, b"x"),
        &hash(&env, 1),
        &hash(&env, 2),
    );

    let early = client.try_reveal_bid(&id, &bidder, &10_0000000, &nonce, &role);
    assert!(early.is_err());

    env.ledger().with_mut(|li| li.timestamp = 2_000);
    let late_bidder = Address::generate(&env);
    let late = client.try_submit_sealed_bid(
        &id,
        &late_bidder,
        &hash(&env, 99),
        &Bytes::from_slice(&env, b"late"),
        &hash(&env, 1),
        &hash(&env, 2),
    );
    assert!(late.is_err());
}

#[test]
fn rejects_bad_reveal_amount_and_commitment() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    let id = client.create_auction(&poster, &token_addr, &50_0000000, &2_000, &3_000, &hash(&env, 3));
    let nonce = hash(&env, 8);
    let role = symbol_short!("coder");
    let commitment = commit_for(&env, &client, id, &bidder, 10_0000000, &nonce, role.clone());
    client.submit_sealed_bid(
        &id,
        &bidder,
        &commitment,
        &Bytes::from_slice(&env, b"x"),
        &hash(&env, 1),
        &hash(&env, 2),
    );

    env.ledger().with_mut(|li| li.timestamp = 2_100);
    assert!(client.try_reveal_bid(&id, &bidder, &0, &nonce, &role).is_err());
    assert!(client
        .try_reveal_bid(&id, &bidder, &60_0000000, &nonce, &role)
        .is_err());
    assert!(client
        .try_reveal_bid(&id, &bidder, &11_0000000, &nonce, &role)
        .is_err());
}

#[test]
fn rejects_duplicate_bid_and_early_clear() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    let id = client.create_auction(&poster, &token_addr, &50_0000000, &2_000, &3_000, &hash(&env, 3));
    client.submit_sealed_bid(
        &id,
        &bidder,
        &hash(&env, 44),
        &Bytes::from_slice(&env, b"x"),
        &hash(&env, 1),
        &hash(&env, 2),
    );
    assert!(client
        .try_submit_sealed_bid(
            &id,
            &bidder,
            &hash(&env, 45),
            &Bytes::from_slice(&env, b"y"),
            &hash(&env, 1),
            &hash(&env, 2),
        )
        .is_err());
    assert!(client.try_clear_auction(&id).is_err());
}

#[test]
fn rejects_invalid_create_params() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    assert!(client
        .try_create_auction(&poster, &token_addr, &0, &2_000, &3_000, &hash(&env, 1))
        .is_err());
    assert!(client
        .try_create_auction(&poster, &token_addr, &10, &900, &3_000, &hash(&env, 1))
        .is_err());
    assert!(client
        .try_create_auction(&poster, &token_addr, &10, &2_000, &2_000, &hash(&env, 1))
        .is_err());
}

#[test]
fn missing_auction_errors() {
    let (_env, client, _admin, _token_addr, _token, _token_admin) = setup();
    assert!(client.try_get_auction(&99).is_err());
}
