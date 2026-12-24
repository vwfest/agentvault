#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::Address as _,
    token::TokenClient,
    Address, Env, String,
};

fn setup() -> (Env, TokenClient<'static>, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(
        TestUsdc,
        TestUsdcArgs::__constructor(
            &admin,
            &7u32,
            &String::from_str(&env, "AgentVault USD"),
            &String::from_str(&env, "avUSDC"),
        ),
    );
    let client = TokenClient::new(&env, &contract_id);
    (env, client, admin, contract_id)
}

#[test]
fn mint_transfer_and_metadata() {
    let (env, client, admin, contract_id) = setup();
    let user = Address::generate(&env);
    let other = Address::generate(&env);
    let token = TestUsdcClient::new(&env, &contract_id);

    token.mint(&user, &1_000_0000000);
    assert_eq!(client.balance(&user), 1_000_0000000);
    client.transfer(&user, &other, &250_0000000);
    assert_eq!(client.balance(&user), 750_0000000);
    assert_eq!(client.balance(&other), 250_0000000);
    assert_eq!(client.decimals(), 7);
    assert_eq!(client.symbol(), String::from_str(&env, "avUSDC"));
    let _ = admin;
}

#[test]
fn transfer_requires_balance() {
    let (env, client, _admin, _id) = setup();
    let user = Address::generate(&env);
    let other = Address::generate(&env);
    assert!(client.try_transfer(&user, &other, &1).is_err());
}
