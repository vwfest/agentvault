#![cfg(test)]
extern crate std;

use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::xdr::{ScErrorCode, ScErrorType};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, BytesN as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, Error, IntoVal, Val,
};

use super::{MlDsaAccount, MlDsaAccountArgs, CONTEXT, PUBLIC_KEY_LEN, SIGNATURE_LEN};
use agent_vault::{AgentVault, AgentVaultClient, Groth16Proof};
use std::path::PathBuf;
use std::process::Command;
use std::string::{String, ToString};
use std::vec::Vec;

fn repo_root() -> PathBuf {
    let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    dir.pop();
    dir.pop();
    dir
}

fn addr_string(addr: &Address) -> String {
    let s = addr.to_string();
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

fn json_string_field(json: &str, key: &str) -> String {
    let needle = std::format!("\"{key}\":\"");
    let start = json.find(&needle).expect("missing json field") + needle.len();
    let end = json[start..].find('"').unwrap() + start;
    String::from(&json[start..end])
}

fn prove_for_mldsa(
    env: &Env,
    auction_id: u64,
    max_budget: i128,
    bidder: &Address,
    role: &str,
    bid_amount: i128,
    nonce: &BytesN<32>,
) -> Groth16Proof {
    let output = Command::new("npx")
        .current_dir(repo_root())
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
    let proof_at = json.find("\"proof\":").expect("missing proof object");
    let a = hex_decode(&json_string_field(&json[proof_at..], "a"));
    let b = hex_decode(&json_string_field(&json[proof_at..], "b"));
    let c = hex_decode(&json_string_field(&json[proof_at..], "c"));
    Groth16Proof {
        a: BytesN::from_array(env, &a.try_into().unwrap()),
        b: BytesN::from_array(env, &b.try_into().unwrap()),
        c: BytesN::from_array(env, &c.try_into().unwrap()),
    }
}

fn generate_keypair(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn sign(
    e: &Env,
    signer: &ExpandedSigningKey<MlDsa65>,
    payload: &BytesN<32>,
    context: &[u8],
) -> Val {
    let signature = signer
        .sign_deterministic(payload.to_array().as_slice(), context)
        .unwrap();
    BytesN::<SIGNATURE_LEN>::from_array(e, &signature.encode().into()).into_val(e)
}

fn create_account(e: &Env, signer: &ExpandedSigningKey<MlDsa65>) -> Address {
    let public_key = BytesN::<PUBLIC_KEY_LEN>::from_array(e, &signer.verifying_key().encode().into());
    e.register(MlDsaAccount, MlDsaAccountArgs::__constructor(&public_key))
}

fn invalid_signature_error() -> Error {
    Error::from_type_and_code(ScErrorType::Crypto, ScErrorCode::InvalidInput)
}

#[test]
fn test_valid_signature() {
    let env = Env::default();
    let signer = generate_keypair(0);
    let account = create_account(&env, &signer);
    let payload = BytesN::random(&env);
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &account,
            &payload,
            sign(&env, &signer, &payload, CONTEXT),
            &vec![&env],
        ),
        Ok(())
    );
}

#[test]
fn test_signature_by_other_key() {
    let env = Env::default();
    let signer = generate_keypair(0);
    let account = create_account(&env, &signer);
    let other = generate_keypair(1);
    let payload = BytesN::random(&env);
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &account,
            &payload,
            sign(&env, &other, &payload, CONTEXT),
            &vec![&env],
        ),
        Err(Ok(invalid_signature_error()))
    );
}

#[test]
fn test_signature_of_other_payload() {
    let env = Env::default();
    let signer = generate_keypair(0);
    let account = create_account(&env, &signer);
    let payload = BytesN::random(&env);
    let other_payload = BytesN::random(&env);
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &account,
            &payload,
            sign(&env, &signer, &other_payload, CONTEXT),
            &vec![&env],
        ),
        Err(Ok(invalid_signature_error()))
    );
}

#[test]
fn test_signature_with_wrong_context() {
    let env = Env::default();
    let signer = generate_keypair(0);
    let account = create_account(&env, &signer);
    let payload = BytesN::random(&env);
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &account,
            &payload,
            sign(&env, &signer, &payload, b""),
            &vec![&env],
        ),
        Err(Ok(invalid_signature_error()))
    );
}

#[test]
fn measures_mldsa65_check_auth_budget() {
    let env = Env::default();
    let signer = generate_keypair(7);
    let account = create_account(&env, &signer);
    let payload = BytesN::random(&env);

    env.cost_estimate().budget().reset_tracker();
    let result = env.try_invoke_contract_check_auth::<Error>(
        &account,
        &payload,
        sign(&env, &signer, &payload, CONTEXT),
        &vec![&env],
    );
    assert_eq!(result, Ok(()));

    let cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let mem = env.cost_estimate().budget().memory_bytes_cost();
    std::println!("ML-DSA-65 __check_auth CPU instructions: {cpu}");
    std::println!("ML-DSA-65 __check_auth memory bytes: {mem}");
    // Protocol 30 host verification must fit the default 100M instruction budget.
    assert!(cpu > 0, "expected a non-zero CPU measurement");
    assert!(
        cpu < 100_000_000,
        "ML-DSA-65 verification exceeded the 100M instruction budget: {cpu}"
    );
}

#[test]
fn mldsa_account_can_submit_sealed_bid() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token_addr = sac.address();
    let token_admin = StellarAssetClient::new(&env, &token_addr);
    let token = TokenClient::new(&env, &token_addr);

    let poster = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);

    let vault_id = env.register(AgentVault, ());
    let vault = AgentVaultClient::new(&env, &vault_id);

    let signer = generate_keypair(3);
    let bidder = create_account(&env, &signer);

    let auction_id = vault.create_auction(
        &poster,
        &token_addr,
        &50_0000000,
        &2_000,
        &3_000,
        &BytesN::from_array(&env, &[9u8; 32]),
    );

    let mut nonce_bytes = [4u8; 32];
    nonce_bytes[0] = 0;
    let nonce = BytesN::from_array(&env, &nonce_bytes);
    let role = symbol_short!("coder");
    let commitment = vault.compute_commitment(&auction_id, &bidder, &25_0000000, &nonce, &role);
    let pubkey_hash = {
        let pk = BytesN::<PUBLIC_KEY_LEN>::from_array(&env, &signer.verifying_key().encode().into());
        env.crypto().sha256(&pk.into())
    };
    let proof = prove_for_mldsa(&env, auction_id, 50_0000000, &bidder, "coder", 25_0000000, &nonce);

    vault.submit_sealed_bid(
        &auction_id,
        &bidder,
        &commitment,
        &Bytes::from_slice(&env, b"encrypted-coder-bid"),
        &pubkey_hash.into(),
        &BytesN::from_array(&env, &[8u8; 32]),
        &proof,
        &role,
    );

    env.ledger().with_mut(|li| li.timestamp = 2_000);
    vault.reveal_bid(&auction_id, &bidder, &25_0000000, &nonce, &role);
    env.ledger().with_mut(|li| li.timestamp = 3_000);
    vault.clear_auction(&auction_id);

    assert_eq!(token.balance(&bidder), 25_0000000);
    assert_eq!(token.balance(&poster), 75_0000000);
}

#[test]
fn measures_combined_mldsa_and_groth16_submit() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token_addr = sac.address();
    let token_admin = StellarAssetClient::new(&env, &token_addr);

    let poster = Address::generate(&env);
    token_admin.mint(&poster, &100_0000000);

    let vault_id = env.register(AgentVault, ());
    let vault = AgentVaultClient::new(&env, &vault_id);

    let signer = generate_keypair(9);
    let bidder = create_account(&env, &signer);
    let auction_id = vault.create_auction(
        &poster,
        &token_addr,
        &50_0000000,
        &2_000,
        &3_000,
        &BytesN::from_array(&env, &[9u8; 32]),
    );

    let mut nonce_bytes = [5u8; 32];
    nonce_bytes[0] = 0;
    let nonce = BytesN::from_array(&env, &nonce_bytes);
    let role = symbol_short!("coder");
    let commitment = vault.compute_commitment(&auction_id, &bidder, &25_0000000, &nonce, &role);
    let proof = prove_for_mldsa(&env, auction_id, 50_0000000, &bidder, "coder", 25_0000000, &nonce);
    let payload = BytesN::random(&env);

    env.cost_estimate().budget().reset_tracker();
    let auth = env.try_invoke_contract_check_auth::<super::Error>(
        &bidder,
        &payload,
        sign(&env, &signer, &payload, CONTEXT),
        &vec![&env],
    );
    assert_eq!(auth, Ok(()));
    let auth_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let auth_mem = env.cost_estimate().budget().memory_bytes_cost();

    env.cost_estimate().budget().reset_tracker();
    vault.submit_sealed_bid(
        &auction_id,
        &bidder,
        &commitment,
        &Bytes::from_slice(&env, b"encrypted-coder-bid"),
        &BytesN::from_array(&env, &[1u8; 32]),
        &BytesN::from_array(&env, &[2u8; 32]),
        &proof,
        &role,
    );
    let submit_cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let submit_mem = env.cost_estimate().budget().memory_bytes_cost();
    let cpu = auth_cpu + submit_cpu;
    let mem = auth_mem + submit_mem;
    std::println!("ML-DSA-65 __check_auth CPU instructions: {auth_cpu}");
    std::println!("ML-DSA-65 __check_auth memory bytes: {auth_mem}");
    std::println!("submit_sealed_bid Groth16 CPU instructions: {submit_cpu}");
    std::println!("submit_sealed_bid Groth16 memory bytes: {submit_mem}");
    std::println!("Combined ML-DSA-65 + BN254 Groth16 submit CPU instructions: {cpu}");
    std::println!("Combined ML-DSA-65 + BN254 Groth16 submit memory bytes: {mem}");
    assert!(cpu < 100_000_000, "combined auth+submit exceeded 100M CPU: {cpu}");
}

#[test]
fn test_single_bit_flip_in_signature_rejected() {
    let env = Env::default();
    let signer = generate_keypair(21);
    let account = create_account(&env, &signer);
    let payload = BytesN::random(&env);
    let raw_sig: [u8; SIGNATURE_LEN] = signer
        .sign_deterministic(payload.to_array().as_slice(), CONTEXT)
        .unwrap()
        .encode()
        .into();

    for idx in [0usize, SIGNATURE_LEN / 2, SIGNATURE_LEN - 1] {
        let mut flipped = raw_sig;
        flipped[idx] ^= 0x01;
        let bad_sig: Val = BytesN::<SIGNATURE_LEN>::from_array(&env, &flipped).into_val(&env);
        let res = env.try_invoke_contract_check_auth::<Error>(
            &account,
            &payload,
            bad_sig,
            &vec![&env],
        );
        assert_eq!(
            res,
            Err(Ok(invalid_signature_error())),
            "expected single-bit flip at byte {idx} to be rejected"
        );
    }
}

#[test]
fn test_all_zero_and_all_ff_signatures_rejected() {
    let env = Env::default();
    let signer = generate_keypair(22);
    let account = create_account(&env, &signer);
    let payload = BytesN::random(&env);

    for fill in [0x00u8, 0xffu8] {
        let bad_sig: Val = BytesN::<SIGNATURE_LEN>::from_array(&env, &[fill; SIGNATURE_LEN]).into_val(&env);
        let res = env.try_invoke_contract_check_auth::<Error>(
            &account,
            &payload,
            bad_sig,
            &vec![&env],
        );
        assert_eq!(
            res,
            Err(Ok(invalid_signature_error())),
            "expected {fill:#04x}-filled signature to be rejected"
        );
    }
}

#[test]
fn test_corrupted_public_key_rejects_valid_signature() {
    let env = Env::default();
    let signer = generate_keypair(23);
    let mut pk_bytes: [u8; PUBLIC_KEY_LEN] = signer.verifying_key().encode().into();
    pk_bytes[100] ^= 0x01;
    let corrupted_pk = BytesN::from_array(&env, &pk_bytes);
    let account = env.register(MlDsaAccount, MlDsaAccountArgs::__constructor(&corrupted_pk));

    let payload = BytesN::random(&env);
    let sig = sign(&env, &signer, &payload, CONTEXT);
    let res = env.try_invoke_contract_check_auth::<Error>(
        &account,
        &payload,
        sig,
        &vec![&env],
    );
    assert_eq!(res, Err(Ok(invalid_signature_error())));
}

#[test]
fn test_owner_and_pubkey_hash_match_deployed_key() {
    let env = Env::default();
    let signer = generate_keypair(24);
    let pk_bytes: [u8; PUBLIC_KEY_LEN] = signer.verifying_key().encode().into();
    let pk = BytesN::from_array(&env, &pk_bytes);
    let account_id = env.register(MlDsaAccount, MlDsaAccountArgs::__constructor(&pk));
    let client = super::MlDsaAccountClient::new(&env, &account_id);

    assert_eq!(client.owner(), pk);
    let expected_hash: BytesN<32> = env.crypto().sha256(&pk.into()).into();
    assert_eq!(client.owner_pubkey_hash(), expected_hash);
}
