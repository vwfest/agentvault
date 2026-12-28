#![cfg(test)]
extern crate std;

use super::*;
use groth16::Groth16Proof;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env, String as SorobanString,
};
use std::path::PathBuf;
use std::process::Command;
use std::string::{String, ToString};
use std::vec::Vec;

fn setup() -> (
    Env,
    AgentVaultClient<'static>,
    Address,
    Address,
    TokenClient<'static>,
    StellarAssetClient<'static>,
) {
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

fn salt(env: &Env, tag: u8) -> BytesN<32> {
    let mut bytes = [tag; 32];
    bytes[0] = 0;
    BytesN::from_array(env, &bytes)
}

fn repo_root() -> PathBuf {
    let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    dir.pop();
    dir.pop();
    dir
}

fn addr_string(addr: &Address) -> String {
    let s: SorobanString = addr.to_string();
    let mut buf = std::vec![0u8; s.len() as usize];
    s.copy_into_slice(&mut buf);
    String::from_utf8(buf).unwrap()
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode(hex: &str) -> Vec<u8> {
    let hex = hex.trim();
    let mut out = Vec::with_capacity(hex.len() / 2);
    let bytes = hex.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        let hi = (bytes[i] as char).to_digit(16).unwrap() as u8;
        let lo = (bytes[i + 1] as char).to_digit(16).unwrap() as u8;
        out.push((hi << 4) | lo);
        i += 2;
    }
    out
}

struct ProvenBid {
    commitment: BytesN<32>,
    proof: Groth16Proof,
}

fn prove_bid(
    env: &Env,
    auction_id: u64,
    max_budget: i128,
    bidder: &Address,
    role: &str,
    bid_amount: i128,
    nonce: &BytesN<32>,
) -> ProvenBid {
    let root = repo_root();
    let output = Command::new("npx")
        .current_dir(&root)
        .args([
            "tsx",
            "packages/zk-bid-proof/src/cli.ts",
            "--auction-id",
            &auction_id.to_string(),
            "--max-budget",
            &max_budget.to_string(),
            "--bidder",
            &addr_string(bidder),
            "--role",
            role,
            "--bid-amount",
            &bid_amount.to_string(),
            "--salt",
            &hex_encode(&nonce.to_array()),
        ])
        .output()
        .expect("failed to spawn zk prover");
    if !output.status.success() {
        panic!(
            "zk prover failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let json = String::from_utf8(output.stdout).unwrap();
    let commitment_hex = json_string_field(&json, "commitment");
    let a_hex = json_nested_proof_field(&json, "a");
    let b_hex = json_nested_proof_field(&json, "b");
    let c_hex = json_nested_proof_field(&json, "c");

    let commitment_bytes = hex_decode(&commitment_hex);
    let a_bytes = hex_decode(&a_hex);
    let b_bytes = hex_decode(&b_hex);
    let c_bytes = hex_decode(&c_hex);
    ProvenBid {
        commitment: BytesN::from_array(env, &commitment_bytes.try_into().unwrap()),
        proof: Groth16Proof {
            a: BytesN::from_array(env, &a_bytes.try_into().unwrap()),
            b: BytesN::from_array(env, &b_bytes.try_into().unwrap()),
            c: BytesN::from_array(env, &c_bytes.try_into().unwrap()),
        },
    }
}

fn json_string_field(json: &str, key: &str) -> String {
    let needle = std::format!("\"{key}\":\"");
    let start = json.find(&needle).expect("missing json field") + needle.len();
    let end = json[start..].find('"').unwrap() + start;
    String::from(&json[start..end])
}

fn json_nested_proof_field(json: &str, key: &str) -> String {
    let proof_at = json.find("\"proof\":").expect("missing proof object");
    json_string_field(&json[proof_at..], key)
}

fn submit(
    client: &AgentVaultClient,
    auction_id: u64,
    bidder: &Address,
    proven: &ProvenBid,
    role: soroban_sdk::Symbol,
    tag: u8,
) {
    client.submit_sealed_bid(
        &auction_id,
        bidder,
        &proven.commitment,
        &Bytes::from_slice(&client.env, b"enc"),
        &hash(&client.env, tag),
        &hash(&client.env, tag + 10),
        &proven.proof,
        &role,
    );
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

    let n1 = salt(&env, 11);
    let n2 = salt(&env, 12);
    let n3 = salt(&env, 13);
    let designer_role = symbol_short!("designer");
    let coder_role = symbol_short!("coder");
    let writer_role = symbol_short!("writer");

    let p1 = prove_bid(&env, id, budget, &designer, "designer", 80_0000000, &n1);
    let p2 = prove_bid(&env, id, budget, &coder, "coder", 55_0000000, &n2);
    let p3 = prove_bid(&env, id, budget, &writer, "writer", 70_0000000, &n3);

    submit(&client, id, &designer, &p1, designer_role.clone(), 21);
    submit(&client, id, &coder, &p2, coder_role.clone(), 22);
    submit(&client, id, &writer, &p3, writer_role.clone(), 23);

    assert_eq!(client.get_bidders(&id).len(), 3);
    let sealed = client.get_bid(&id, &coder);
    assert!(!sealed.revealed);
    assert_eq!(sealed.bid_commitment, p2.commitment);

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

    let budget = 80_0000000i128;
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 2));
    let nonce = salt(&env, 9);
    let role = symbol_short!("coder");
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 40_0000000, &nonce);
    submit(&client, id, &bidder, &proven, role, 4);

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
    let budget = 50_0000000i128;
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 3));

    let nonce = salt(&env, 8);
    let role = symbol_short!("coder");
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 10_0000000, &nonce);
    submit(&client, id, &bidder, &proven, role.clone(), 1);

    let early = client.try_reveal_bid(&id, &bidder, &10_0000000, &nonce, &role);
    assert!(early.is_err());

    env.ledger().with_mut(|li| li.timestamp = 2_000);
    let late_bidder = Address::generate(&env);
    let late_nonce = salt(&env, 18);
    let late_proof = prove_bid(&env, id, budget, &late_bidder, "coder", 10_0000000, &late_nonce);
    let late = client.try_submit_sealed_bid(
        &id,
        &late_bidder,
        &late_proof.commitment,
        &Bytes::from_slice(&env, b"late"),
        &hash(&env, 1),
        &hash(&env, 2),
        &late_proof.proof,
        &role,
    );
    assert!(late.is_err());
}

#[test]
fn rejects_bad_reveal_amount_and_commitment() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    let budget = 50_0000000i128;
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 3));
    let nonce = salt(&env, 8);
    let role = symbol_short!("coder");
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 10_0000000, &nonce);
    submit(&client, id, &bidder, &proven, role.clone(), 1);

    env.ledger().with_mut(|li| li.timestamp = 2_100);
    assert!(client.try_reveal_bid(&id, &bidder, &0, &nonce, &role).is_err());
    assert!(client
        .try_reveal_bid(&id, &bidder, &60_0000000, &nonce, &role)
        .is_err());
    assert!(client
        .try_reveal_bid(&id, &bidder, &11_0000000, &nonce, &role)
        .is_err());
    let wrong_salt = salt(&env, 99);
    assert!(client
        .try_reveal_bid(&id, &bidder, &10_0000000, &wrong_salt, &role)
        .is_err());
}

#[test]
fn rejects_duplicate_bid_and_early_clear() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    let budget = 50_0000000i128;
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 3));
    let nonce = salt(&env, 4);
    let role = symbol_short!("coder");
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 10_0000000, &nonce);
    submit(&client, id, &bidder, &proven, role.clone(), 1);
    assert!(client
        .try_submit_sealed_bid(
            &id,
            &bidder,
            &proven.commitment,
            &Bytes::from_slice(&env, b"y"),
            &hash(&env, 1),
            &hash(&env, 2),
            &proven.proof,
            &role,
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

#[test]
fn rejects_zero_bid_proof_generation() {
    let root = repo_root();
    let output = Command::new("npx")
        .current_dir(&root)
        .args([
            "tsx",
            "packages/zk-bid-proof/src/cli.ts",
            "--auction-id",
            "1",
            "--max-budget",
            "500000000",
            "--bidder",
            "CAKLPDQ5YMY4QF54IGC5W3PSWLEAHFXG7JMBN76OMHJ5OP63LVF3Y67C",
            "--role",
            "coder",
            "--bid-amount",
            "0",
        ])
        .output()
        .unwrap();
    assert!(!output.status.success());
}

#[test]
fn rejects_over_budget_proof_generation() {
    let root = repo_root();
    let output = Command::new("npx")
        .current_dir(&root)
        .args([
            "tsx",
            "packages/zk-bid-proof/src/cli.ts",
            "--auction-id",
            "1",
            "--max-budget",
            "500000000",
            "--bidder",
            "CAKLPDQ5YMY4QF54IGC5W3PSWLEAHFXG7JMBN76OMHJ5OP63LVF3Y67C",
            "--role",
            "coder",
            "--bid-amount",
            "500000001",
        ])
        .output()
        .unwrap();
    assert!(!output.status.success());
}

#[test]
fn rejects_tampered_proof_bytes() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    let budget = 50_0000000i128;
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 3));
    let nonce = salt(&env, 8);
    let role = symbol_short!("coder");
    let mut proven = prove_bid(&env, id, budget, &bidder, "coder", 10_0000000, &nonce);
    let mut a = proven.proof.a.to_array();
    a[63] ^= 0x01;
    proven.proof.a = BytesN::from_array(&env, &a);
    let result = client.try_submit_sealed_bid(
        &id,
        &bidder,
        &proven.commitment,
        &Bytes::from_slice(&env, b"x"),
        &hash(&env, 1),
        &hash(&env, 2),
        &proven.proof,
        &role,
    );
    assert!(result.is_err());
}

#[test]
fn rejects_proof_replayed_for_other_auction_or_budget() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &300_0000000);
    let budget = 50_0000000i128;
    let id1 = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 3));
    let id2 = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 4));
    let id3 = client.create_auction(&poster, &token_addr, &80_0000000, &2_000, &3_000, &hash(&env, 5));
    let nonce = salt(&env, 8);
    let role = symbol_short!("coder");
    let proven = prove_bid(&env, id1, budget, &bidder, "coder", 10_0000000, &nonce);

    assert!(client
        .try_submit_sealed_bid(
            &id2,
            &bidder,
            &proven.commitment,
            &Bytes::from_slice(&env, b"x"),
            &hash(&env, 1),
            &hash(&env, 2),
            &proven.proof,
            &role,
        )
        .is_err());
    assert!(client
        .try_submit_sealed_bid(
            &id3,
            &bidder,
            &proven.commitment,
            &Bytes::from_slice(&env, b"x"),
            &hash(&env, 1),
            &hash(&env, 2),
            &proven.proof,
            &role,
        )
        .is_err());
}

#[test]
fn measures_groth16_and_submit_budget() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);
    let budget = 50_0000000i128;
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 3));
    let nonce = salt(&env, 8);
    let role = symbol_short!("coder");
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 10_0000000, &nonce);
    let binding = client.compute_bidder_hash(&bidder, &role);

    env.cost_estimate().budget().reset_tracker();
    let ok = client.verify_bid_proof(
        &proven.proof,
        &proven.commitment,
        &id,
        &budget,
        &binding,
    );
    assert!(ok);
    let verify_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let verify_mem = env.cost_estimate().budget().memory_bytes_cost();
    std::println!("BN254 Groth16 verify CPU instructions: {verify_cpu}");
    std::println!("BN254 Groth16 verify memory bytes: {verify_mem}");
    assert!(verify_cpu > 0);
    assert!(verify_cpu < 100_000_000);

    env.cost_estimate().budget().reset_tracker();
    client.submit_sealed_bid(
        &id,
        &bidder,
        &proven.commitment,
        &Bytes::from_slice(&env, b"enc"),
        &hash(&env, 1),
        &hash(&env, 2),
        &proven.proof,
        &role,
    );
    let submit_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let submit_mem = env.cost_estimate().budget().memory_bytes_cost();
    std::println!("submit_sealed_bid Groth16 CPU instructions: {submit_cpu}");
    std::println!("submit_sealed_bid Groth16 memory bytes: {submit_mem}");
    assert!(submit_cpu < 100_000_000);
}

#[test]
fn boundary_bid_one_stroop_and_exact_max_budget() {
    let (env, client, _admin, token_addr, token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder_min = Address::generate(&env);
    let bidder_max = Address::generate(&env);
    let budget = 50_0000000i128;
    token_admin.mint(&poster, &(budget * 2));

    // Auction A: winning bid == 1 stroop (minimum positive bid)
    let id_min = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 31));
    let nonce_min = salt(&env, 31);
    let role = symbol_short!("coder");
    let proven_min = prove_bid(&env, id_min, budget, &bidder_min, "coder", 1, &nonce_min);
    client.submit_sealed_bid(
        &id_min,
        &bidder_min,
        &proven_min.commitment,
        &Bytes::from_slice(&env, b"min"),
        &hash(&env, 1),
        &hash(&env, 2),
        &proven_min.proof,
        &role,
    );

    // Auction B: winning bid == exact max_budget (zero refund to poster)
    let id_max = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 32));
    let nonce_max = salt(&env, 32);
    let proven_max = prove_bid(&env, id_max, budget, &bidder_max, "coder", budget, &nonce_max);
    client.submit_sealed_bid(
        &id_max,
        &bidder_max,
        &proven_max.commitment,
        &Bytes::from_slice(&env, b"max"),
        &hash(&env, 3),
        &hash(&env, 4),
        &proven_max.proof,
        &role,
    );

    env.ledger().with_mut(|li| li.timestamp = 2_500);
    client.reveal_bid(&id_min, &bidder_min, &1, &nonce_min, &role);
    client.reveal_bid(&id_max, &bidder_max, &budget, &nonce_max, &role);

    env.ledger().with_mut(|li| li.timestamp = 3_000);
    client.clear_auction(&id_min);
    client.clear_auction(&id_max);

    assert_eq!(token.balance(&bidder_min), 1);
    assert_eq!(token.balance(&bidder_max), budget);
    assert_eq!(token.balance(&poster), budget - 1);
    assert_eq!(client.get_auction(&id_min).winning_bid, 1);
    assert_eq!(client.get_auction(&id_max).winning_bid, budget);
}

#[test]
fn tie_breaker_selects_lexicographically_smaller_address() {
    let (env, client, _admin, token_addr, token, token_admin) = setup();
    let poster = Address::generate(&env);
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    let expected_winner = if a < b { a.clone() } else { b.clone() };
    let expected_loser = if a < b { b.clone() } else { a.clone() };

    let budget = 50_0000000i128;
    let tied_bid = 25_0000000i128;
    token_admin.mint(&poster, &budget);
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 33));

    // Submit the larger address FIRST to prove tie-breaking is deterministic by address, not insertion order
    let role = symbol_short!("coder");
    let nonce_l = salt(&env, 33);
    let nonce_w = salt(&env, 34);
    let proven_l = prove_bid(&env, id, budget, &expected_loser, "coder", tied_bid, &nonce_l);
    let proven_w = prove_bid(&env, id, budget, &expected_winner, "coder", tied_bid, &nonce_w);

    client.submit_sealed_bid(
        &id,
        &expected_loser,
        &proven_l.commitment,
        &Bytes::from_slice(&env, b"l"),
        &hash(&env, 1),
        &hash(&env, 2),
        &proven_l.proof,
        &role,
    );
    client.submit_sealed_bid(
        &id,
        &expected_winner,
        &proven_w.commitment,
        &Bytes::from_slice(&env, b"w"),
        &hash(&env, 3),
        &hash(&env, 4),
        &proven_w.proof,
        &role,
    );

    env.ledger().with_mut(|li| li.timestamp = 2_000);
    client.reveal_bid(&id, &expected_loser, &tied_bid, &nonce_l, &role);
    client.reveal_bid(&id, &expected_winner, &tied_bid, &nonce_w, &role);

    env.ledger().with_mut(|li| li.timestamp = 3_000);
    client.clear_auction(&id);

    let auction = client.get_auction(&id);
    assert_eq!(auction.status, AuctionStatus::Cleared);
    assert_eq!(auction.winner, Some(expected_winner.clone()));
    assert_eq!(auction.winning_bid, tied_bid);
    assert_eq!(token.balance(&expected_winner), tied_bid);
    assert_eq!(token.balance(&expected_loser), 0);
    assert_eq!(token.balance(&poster), budget - tied_bid);
}

#[test]
fn unrevealed_bids_ignored_during_clear() {
    let (env, client, _admin, token_addr, token, token_admin) = setup();
    let poster = Address::generate(&env);
    let ghost = Address::generate(&env);
    let honest = Address::generate(&env);
    let budget = 50_0000000i128;
    token_admin.mint(&poster, &budget);
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 35));

    let role = symbol_short!("coder");
    let nonce_g = salt(&env, 35);
    let nonce_h = salt(&env, 36);
    // Ghost commits a lower bid (10 USDC) but never reveals; honest commits & reveals 30 USDC
    let proven_g = prove_bid(&env, id, budget, &ghost, "coder", 10_0000000, &nonce_g);
    let proven_h = prove_bid(&env, id, budget, &honest, "coder", 30_0000000, &nonce_h);

    client.submit_sealed_bid(
        &id,
        &ghost,
        &proven_g.commitment,
        &Bytes::from_slice(&env, b"g"),
        &hash(&env, 1),
        &hash(&env, 2),
        &proven_g.proof,
        &role,
    );
    client.submit_sealed_bid(
        &id,
        &honest,
        &proven_h.commitment,
        &Bytes::from_slice(&env, b"h"),
        &hash(&env, 3),
        &hash(&env, 4),
        &proven_h.proof,
        &role,
    );

    env.ledger().with_mut(|li| li.timestamp = 2_100);
    client.reveal_bid(&id, &honest, &30_0000000, &nonce_h, &role);

    env.ledger().with_mut(|li| li.timestamp = 3_000);
    client.clear_auction(&id);

    let auction = client.get_auction(&id);
    assert_eq!(auction.status, AuctionStatus::Cleared);
    assert_eq!(auction.winner, Some(honest.clone()));
    assert_eq!(auction.winning_bid, 30_0000000);
    assert_eq!(token.balance(&honest), 30_0000000);
    assert_eq!(token.balance(&ghost), 0);
    assert_eq!(token.balance(&poster), 20_0000000);
}

#[test]
fn zero_bids_committed_cancels_and_refunds_poster() {
    let (env, client, _admin, token_addr, token, token_admin) = setup();
    let poster = Address::generate(&env);
    let budget = 40_0000000i128;
    token_admin.mint(&poster, &budget);
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 37));
    assert_eq!(token.balance(&poster), 0);

    env.ledger().with_mut(|li| li.timestamp = 3_000);
    client.clear_auction(&id);

    let auction = client.get_auction(&id);
    assert_eq!(auction.status, AuctionStatus::Cancelled);
    assert_eq!(auction.winner, None);
    assert_eq!(token.balance(&poster), budget);

    // Double-clear on a Cancelled auction must fail
    assert!(client.try_clear_auction(&id).is_err());
}

#[test]
fn rejects_double_clear_after_settlement() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    let budget = 50_0000000i128;
    token_admin.mint(&poster, &budget);
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 38));

    let role = symbol_short!("coder");
    let nonce = salt(&env, 38);
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 20_0000000, &nonce);
    client.submit_sealed_bid(
        &id,
        &bidder,
        &proven.commitment,
        &Bytes::from_slice(&env, b"enc"),
        &hash(&env, 1),
        &hash(&env, 2),
        &proven.proof,
        &role,
    );

    env.ledger().with_mut(|li| li.timestamp = 2_000);
    client.reveal_bid(&id, &bidder, &20_0000000, &nonce, &role);

    env.ledger().with_mut(|li| li.timestamp = 3_000);
    client.clear_auction(&id);
    assert_eq!(client.get_auction(&id).status, AuctionStatus::Cleared);

    // Replaying clear_auction must error
    assert!(client.try_clear_auction(&id).is_err());
}

#[test]
fn rejects_late_reveal_double_reveal_unknown_bidder_and_invalid_amounts() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    let stranger = Address::generate(&env);
    let budget = 50_0000000i128;
    token_admin.mint(&poster, &budget);
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 39));

    let role = symbol_short!("coder");
    let nonce = salt(&env, 39);
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 20_0000000, &nonce);
    client.submit_sealed_bid(
        &id,
        &bidder,
        &proven.commitment,
        &Bytes::from_slice(&env, b"enc"),
        &hash(&env, 1),
        &hash(&env, 2),
        &proven.proof,
        &role,
    );

    env.ledger().with_mut(|li| li.timestamp = 2_500);
    // Stranger who never committed
    assert!(client.try_reveal_bid(&id, &stranger, &20_0000000, &nonce, &role).is_err());
    // Invalid reveal amounts: 0, -1, max_budget + 1
    assert!(client.try_reveal_bid(&id, &bidder, &0, &nonce, &role).is_err());
    assert!(client.try_reveal_bid(&id, &bidder, &-1, &nonce, &role).is_err());
    assert!(client.try_reveal_bid(&id, &bidder, &(budget + 1), &nonce, &role).is_err());
    // Wrong role (same amount + salt)
    assert!(client.try_reveal_bid(&id, &bidder, &20_0000000, &nonce, &symbol_short!("designer")).is_err());

    // Valid reveal succeeds
    client.reveal_bid(&id, &bidder, &20_0000000, &nonce, &role);
    // Duplicate reveal fails
    assert!(client.try_reveal_bid(&id, &bidder, &20_0000000, &nonce, &role).is_err());

    // Late reveal at exact reveal_deadline fails
    env.ledger().with_mut(|li| li.timestamp = 3_000);
    assert!(client.try_reveal_bid(&id, &stranger, &20_0000000, &nonce, &role).is_err());
}

#[test]
fn rejects_empty_commitment_reinit_vk_and_i128_boundary_budgets() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);

    // Budget boundaries: > u64::MAX, i128::MAX, i128::MIN, -1, 0
    assert!(client.try_create_auction(&poster, &token_addr, &((u64::MAX as i128) + 1), &2_000, &3_000, &hash(&env, 40)).is_err());
    assert!(client.try_create_auction(&poster, &token_addr, &i128::MAX, &2_000, &3_000, &hash(&env, 40)).is_err());
    assert!(client.try_create_auction(&poster, &token_addr, &i128::MIN, &2_000, &3_000, &hash(&env, 40)).is_err());
    assert!(client.try_create_auction(&poster, &token_addr, &-1, &2_000, &3_000, &hash(&env, 40)).is_err());
    assert!(client.try_create_auction(&poster, &token_addr, &0, &2_000, &3_000, &hash(&env, 40)).is_err());

    // set_vk cannot overwrite constructor-initialized verifying key
    let existing_vk = client.get_vk();
    assert!(client.try_set_vk(&existing_vk).is_err());

    // Empty all-zero commitment rejected before proof verification
    let id = client.create_auction(&poster, &token_addr, &50_0000000, &2_000, &3_000, &hash(&env, 41));
    let zero_proof = Groth16Proof {
        a: BytesN::from_array(&env, &[0u8; 64]),
        b: BytesN::from_array(&env, &[0u8; 128]),
        c: BytesN::from_array(&env, &[0u8; 64]),
    };
    assert!(client
        .try_submit_sealed_bid(
            &id,
            &bidder,
            &BytesN::from_array(&env, &[0u8; 32]),
            &Bytes::from_slice(&env, b"enc"),
            &hash(&env, 1),
            &hash(&env, 2),
            &zero_proof,
            &symbol_short!("coder"),
        )
        .is_err());
}

#[test]
fn rejects_unauthorized_calls_without_auth() {
    // Env WITHOUT mock_all_auths(): require_auth() must reject unauthenticated calls
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
        li.sequence_number = 100;
    });
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token_addr = sac.address();
    let contract_id = env.register(AgentVault, ());
    let client = AgentVaultClient::new(&env, &contract_id);

    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    let zero_proof = Groth16Proof {
        a: BytesN::from_array(&env, &[0u8; 64]),
        b: BytesN::from_array(&env, &[0u8; 128]),
        c: BytesN::from_array(&env, &[0u8; 64]),
    };

    assert!(client
        .try_create_auction(&poster, &token_addr, &50_0000000, &2_000, &3_000, &hash(&env, 42))
        .is_err());
    assert!(client
        .try_submit_sealed_bid(
            &1,
            &bidder,
            &hash(&env, 42),
            &Bytes::from_slice(&env, b"enc"),
            &hash(&env, 1),
            &hash(&env, 2),
            &zero_proof,
            &symbol_short!("coder"),
        )
        .is_err());
    assert!(client
        .try_reveal_bid(&1, &bidder, &10_0000000, &salt(&env, 42), &symbol_short!("coder"))
        .is_err());
}

#[test]
fn verify_bid_proof_rejects_zero_and_corrupted_g1_g2_bytes() {
    let (env, client, _admin, token_addr, _token, token_admin) = setup();
    let poster = Address::generate(&env);
    let bidder = Address::generate(&env);
    let budget = 50_0000000i128;
    token_admin.mint(&poster, &budget);
    let id = client.create_auction(&poster, &token_addr, &budget, &2_000, &3_000, &hash(&env, 43));

    let role = symbol_short!("coder");
    let nonce = salt(&env, 43);
    let proven = prove_bid(&env, id, budget, &bidder, "coder", 15_0000000, &nonce);
    let binding = client.compute_bidder_hash(&bidder, &role);

    // Baseline valid proof
    assert!(client.verify_bid_proof(&proven.proof, &proven.commitment, &id, &budget, &binding));

    // All-zero proof bytes
    let zero_proof = Groth16Proof {
        a: BytesN::from_array(&env, &[0u8; 64]),
        b: BytesN::from_array(&env, &[0u8; 128]),
        c: BytesN::from_array(&env, &[0u8; 64]),
    };
    assert!(!client.verify_bid_proof(&zero_proof, &proven.commitment, &id, &budget, &binding));

    // Flip byte in G2 point b (off-curve point triggers BN254 host Crypto/InvalidInput trap or returns false)
    let mut b_bytes = proven.proof.b.to_array();
    b_bytes[17] ^= 0x01;
    let bad_b = Groth16Proof {
        a: proven.proof.a.clone(),
        b: BytesN::from_array(&env, &b_bytes),
        c: proven.proof.c.clone(),
    };
    assert_ne!(
        client.try_verify_bid_proof(&bad_b, &proven.commitment, &id, &budget, &binding),
        Ok(Ok(true))
    );

    // Flip byte in G1 point c (off-curve point triggers BN254 host Crypto/InvalidInput trap or returns false)
    let mut c_bytes = proven.proof.c.to_array();
    c_bytes[31] ^= 0x01;
    let bad_c = Groth16Proof {
        a: proven.proof.a.clone(),
        b: proven.proof.b.clone(),
        c: BytesN::from_array(&env, &c_bytes),
    };
    assert_ne!(
        client.try_verify_bid_proof(&bad_c, &proven.commitment, &id, &budget, &binding),
        Ok(Ok(true))
    );

    // Mismatched bidder_hash
    let wrong_binding = client.compute_bidder_hash(&bidder, &symbol_short!("designer"));
    assert!(!client.verify_bid_proof(&proven.proof, &proven.commitment, &id, &budget, &wrong_binding));
}
