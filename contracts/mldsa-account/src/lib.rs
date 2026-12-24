//! ML-DSA-65 (FIPS 204) Soroban custom account.
//!
//! Protocol 30 / CAP-87 added `ml_dsa_65_verify`. This account stores a 1952-byte
//! public key and verifies a 3309-byte signature over the host `signature_payload`
//! inside `__check_auth`. AgentVault bids call `bidder.require_auth()`, which
//! routes here when the bidder is this contract's address.
//!
//! The FIPS 204 context is the application string `agentvault-mldsa-v1`.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, Env, Vec,
};

pub const PUBLIC_KEY_LEN: usize = 1952;
pub const SIGNATURE_LEN: usize = 3309;
/// Domain-separation context. Clients must sign with these exact bytes.
pub const CONTEXT: &[u8] = b"agentvault-mldsa-v1";

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
}

#[contract]
pub struct MlDsaAccount;

#[contractimpl]
impl MlDsaAccount {
    pub fn __constructor(env: Env, public_key: BytesN<PUBLIC_KEY_LEN>) {
        env.storage().instance().set(&DataKey::Owner, &public_key);
    }

    pub fn owner(env: Env) -> BytesN<PUBLIC_KEY_LEN> {
        env.storage()
            .instance()
            .get(&DataKey::Owner)
            .unwrap()
    }

    pub fn owner_pubkey_hash(env: Env) -> BytesN<32> {
        let public_key: BytesN<PUBLIC_KEY_LEN> = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .unwrap();
        env.crypto().sha256(&public_key.into()).into()
    }
}

#[contractimpl]
impl CustomAccountInterface for MlDsaAccount {
    type Signature = BytesN<SIGNATURE_LEN>;
    type Error = Error;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Self::Signature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        let public_key: BytesN<PUBLIC_KEY_LEN> = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        let context = Bytes::from_slice(&env, CONTEXT);
        env.crypto()
            .ml_dsa_65_verify(&public_key, &signature_payload.into(), &signature, &context);
        Ok(())
    }
}

mod test;
