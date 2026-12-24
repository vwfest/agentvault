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
use agent_vault::{AgentVault, AgentVaultClient};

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

    let nonce = BytesN::from_array(&env, &[4u8; 32]);
    let role = symbol_short!("coder");
    let commitment = vault.compute_commitment(&auction_id, &bidder, &25_0000000, &nonce, &role);
    let pubkey_hash = {
        let pk = BytesN::<PUBLIC_KEY_LEN>::from_array(&env, &signer.verifying_key().encode().into());
        env.crypto().sha256(&pk.into())
    };

    vault.submit_sealed_bid(
        &auction_id,
        &bidder,
        &commitment,
        &Bytes::from_slice(&env, b"encrypted-coder-bid"),
        &pubkey_hash.into(),
        &BytesN::from_array(&env, &[8u8; 32]),
    );

    env.ledger().with_mut(|li| li.timestamp = 2_000);
    vault.reveal_bid(&auction_id, &bidder, &25_0000000, &nonce, &role);
    env.ledger().with_mut(|li| li.timestamp = 3_000);
    vault.clear_auction(&auction_id);

    assert_eq!(token.balance(&bidder), 25_0000000);
    assert_eq!(token.balance(&poster), 75_0000000);
}
