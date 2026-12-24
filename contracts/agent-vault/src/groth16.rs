//! BN254 Groth16 verifier using Protocol 26+ host functions.
//!
//! Pairing equation:
//! `e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1`
//! where `vk_x = ic[0] + sum(pub_input[i] * ic[i+1])`.

use soroban_sdk::{
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    vec, BytesN, Env, Vec,
};

use crate::vk::{VK_ALPHA_G1, VK_BETA_G2, VK_DELTA_G2, VK_GAMMA_G2, VK_IC_0, VK_IC_1, VK_IC_2, VK_IC_3, VK_IC_4, VK_IC_LEN};
use crate::Error;

/// BN254 scalar field modulus r.
const FR_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];

#[soroban_sdk::contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

#[soroban_sdk::contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Vk {
    pub alpha_g1: BytesN<64>,
    pub beta_g2: BytesN<128>,
    pub gamma_g2: BytesN<128>,
    pub delta_g2: BytesN<128>,
    pub ic: Vec<BytesN<64>>,
}

pub fn embedded_vk(env: &Env) -> Groth16Vk {
    let mut ic = Vec::new(env);
    ic.push_back(BytesN::from_array(env, &VK_IC_0));
    ic.push_back(BytesN::from_array(env, &VK_IC_1));
    ic.push_back(BytesN::from_array(env, &VK_IC_2));
    ic.push_back(BytesN::from_array(env, &VK_IC_3));
    ic.push_back(BytesN::from_array(env, &VK_IC_4));
    Groth16Vk {
        alpha_g1: BytesN::from_array(env, &VK_ALPHA_G1),
        beta_g2: BytesN::from_array(env, &VK_BETA_G2),
        gamma_g2: BytesN::from_array(env, &VK_GAMMA_G2),
        delta_g2: BytesN::from_array(env, &VK_DELTA_G2),
        ic,
    }
}

pub fn canonical_fr(_env: &Env, bytes: &BytesN<32>) -> Result<Bn254Fr, Error> {
    if bytes.to_array() >= FR_MODULUS_BE {
        return Err(Error::InvalidPublicInput);
    }
    Ok(Bn254Fr::from_bytes(bytes.clone()))
}

pub fn fr_from_u64(env: &Env, value: u64) -> BytesN<32> {
    let mut out = [0u8; 32];
    out[24..].copy_from_slice(&value.to_be_bytes());
    BytesN::from_array(env, &out)
}

/// Verify a Groth16 proof for the four public inputs used by bid-validity:
/// `[commitment, auction_id, max_budget, bidder_hash]`.
pub fn verify_groth16(
    env: &Env,
    vk: &Groth16Vk,
    proof: &Groth16Proof,
    public_inputs: &Vec<BytesN<32>>,
) -> Result<(), Error> {
    if vk.ic.len() != VK_IC_LEN || public_inputs.len() + 1 != vk.ic.len() {
        return Err(Error::InvalidProof);
    }

    let bn = env.crypto().bn254();
    let a = Bn254G1Affine::from_bytes(proof.a.clone());
    let b = Bn254G2Affine::from_bytes(proof.b.clone());
    let c = Bn254G1Affine::from_bytes(proof.c.clone());

    if !bn.g1_is_on_curve(&a) || !bn.g1_is_on_curve(&c) {
        return Err(Error::InvalidProof);
    }

    let mut points = Vec::new(env);
    let mut scalars = Vec::new(env);
    points.push_back(Bn254G1Affine::from_bytes(vk.ic.get(0).unwrap()));
    scalars.push_back(canonical_fr(env, &fr_from_u64(env, 1))?);

    for i in 0..public_inputs.len() {
        let input = public_inputs.get(i).unwrap();
        let scalar = canonical_fr(env, &input)?;
        points.push_back(Bn254G1Affine::from_bytes(vk.ic.get(i + 1).unwrap()));
        scalars.push_back(scalar);
    }

    let vk_x = bn.g1_msm(points, scalars);
    let neg_a = -a;
    let vp1 = vec![
        env,
        neg_a,
        Bn254G1Affine::from_bytes(vk.alpha_g1.clone()),
        vk_x,
        c,
    ];
    let vp2 = vec![
        env,
        b,
        Bn254G2Affine::from_bytes(vk.beta_g2.clone()),
        Bn254G2Affine::from_bytes(vk.gamma_g2.clone()),
        Bn254G2Affine::from_bytes(vk.delta_g2.clone()),
    ];

    if bn.pairing_check(vp1, vp2) {
        Ok(())
    } else {
        Err(Error::InvalidProof)
    }
}
