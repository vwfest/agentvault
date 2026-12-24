//! AgentVault sealed-bid auction.
//!
//! A poster escrows `max_budget` of a SEP-41 token (USDC SAC or the demo
//! mintable test USDC). Agents submit a Poseidon commitment plus a BN254
//! Groth16 proof that `0 < bid_amount <= max_budget` and that the commitment
//! binds `(auction_id, bidder_hash, bid_amount, salt)`. After the commit
//! window they reveal `(bid_amount, nonce, role)`. The lowest valid bid wins.
//!
//! `submit_sealed_bid` and `reveal_bid` call `bidder.require_auth()`, so a
//! bidder may be a classic `G...` account or a custom contract account such as
//! the ML-DSA-65 account in `contracts/mldsa-account`.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, crypto::bn254::Bn254Fr,
    panic_with_error, token, xdr::ToXdr, Address, Bytes, BytesN, Env, Symbol, Vec, U256,
};
use soroban_poseidon::poseidon_hash;

mod groth16;
mod vk;

pub use groth16::Groth16Proof;

use groth16::{canonical_fr, embedded_vk, fr_from_u64, verify_groth16, Groth16Vk};

const DAY_IN_LEDGERS: u32 = 17280;
const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;
const PERSIST_BUMP: u32 = 60 * DAY_IN_LEDGERS;
const PERSIST_THRESHOLD: u32 = PERSIST_BUMP - DAY_IN_LEDGERS;
const U64_MAX_I128: i128 = u64::MAX as i128;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AuctionNotFound = 1,
    BidNotFound = 2,
    InvalidBudget = 3,
    InvalidDeadlines = 4,
    CommitPhaseClosed = 5,
    RevealPhaseNotOpen = 6,
    RevealPhaseClosed = 7,
    ClearTooEarly = 8,
    AlreadyBid = 9,
    AlreadyRevealed = 10,
    CommitmentMismatch = 11,
    InvalidBidAmount = 12,
    AuctionNotOpen = 13,
    AlreadySettled = 14,
    EmptyCommitment = 15,
    InvalidProof = 16,
    InvalidPublicInput = 17,
    VkAlreadySet = 18,
    VkNotInitialized = 19,
    InvalidSalt = 20,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AuctionStatus {
    Open,
    Cleared,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Auction {
    pub id: u64,
    pub poster: Address,
    pub token: Address,
    pub max_budget: i128,
    pub commit_deadline: u64,
    pub reveal_deadline: u64,
    pub metadata_hash: BytesN<32>,
    pub status: AuctionStatus,
    pub bid_count: u32,
    pub reveal_count: u32,
    pub winner: Option<Address>,
    pub winning_bid: i128,
    pub winning_role: Option<Symbol>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SealedBid {
    pub auction_id: u64,
    pub bidder: Address,
    pub bid_commitment: BytesN<32>,
    pub encrypted_bid: Bytes,
    pub mldsa_pubkey_hash: BytesN<32>,
    pub mldsa_sig_hash: BytesN<32>,
    pub revealed: bool,
    pub bid_amount: i128,
    pub nonce: BytesN<32>,
    pub role: Option<Symbol>,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    NextId,
    Auction(u64),
    Bid(u64, Address),
    Bidders(u64),
    VerifyingKey,
}

#[contractevent]
pub struct AuctionCreated {
    #[topic]
    pub auction_id: u64,
    #[topic]
    pub poster: Address,
    pub token: Address,
    pub max_budget: i128,
    pub commit_deadline: u64,
    pub reveal_deadline: u64,
}

#[contractevent]
pub struct BidCommitted {
    #[topic]
    pub auction_id: u64,
    #[topic]
    pub bidder: Address,
    pub bid_commitment: BytesN<32>,
    pub mldsa_pubkey_hash: BytesN<32>,
    pub mldsa_sig_hash: BytesN<32>,
}

#[contractevent]
pub struct BidRevealed {
    #[topic]
    pub auction_id: u64,
    #[topic]
    pub bidder: Address,
    pub bid_amount: i128,
    pub role: Symbol,
}

#[contractevent]
pub struct AuctionCleared {
    #[topic]
    pub auction_id: u64,
    #[topic]
    pub winner: Address,
    pub winning_bid: i128,
    pub refund: i128,
    pub role: Symbol,
}

#[contractevent]
pub struct AuctionCancelled {
    #[topic]
    pub auction_id: u64,
    #[topic]
    pub poster: Address,
    pub refund: i128,
}

#[contract]
pub struct AgentVault;

#[contractimpl]
impl AgentVault {
    /// Store the Groth16 verifying key. Existing tests call `register` with no
    /// constructor args, so the embedded circuit VK is installed here.
    pub fn __constructor(env: Env) {
        env.storage()
            .instance()
            .set(&DataKey::VerifyingKey, &embedded_vk(&env));
    }

    /// Admin-once VK initializer for deployments that prefer an explicit call.
    /// No-ops with `VkAlreadySet` if the constructor already stored a key.
    pub fn set_vk(env: Env, vk: Groth16Vk) {
        if env.storage().instance().has(&DataKey::VerifyingKey) {
            panic_with_error!(&env, Error::VkAlreadySet);
        }
        env.storage().instance().set(&DataKey::VerifyingKey, &vk);
    }

    pub fn get_vk(env: Env) -> Groth16Vk {
        load_vk(&env)
    }

    /// Create an auction and escrow `max_budget` of `token` from `poster`.
    /// Deadlines are ledger timestamps (seconds). Returns the new auction id.
    pub fn create_auction(
        env: Env,
        poster: Address,
        token: Address,
        max_budget: i128,
        commit_deadline: u64,
        reveal_deadline: u64,
        metadata_hash: BytesN<32>,
    ) -> u64 {
        poster.require_auth();
        if max_budget <= 0 || max_budget > U64_MAX_I128 {
            panic_with_error!(&env, Error::InvalidBudget);
        }
        let now = env.ledger().timestamp();
        if commit_deadline <= now || reveal_deadline <= commit_deadline {
            panic_with_error!(&env, Error::InvalidDeadlines);
        }

        token::Client::new(&env, &token).transfer(
            &poster,
            env.current_contract_address(),
            &max_budget,
        );

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));

        let auction = Auction {
            id,
            poster: poster.clone(),
            token,
            max_budget,
            commit_deadline,
            reveal_deadline,
            metadata_hash,
            status: AuctionStatus::Open,
            bid_count: 0,
            reveal_count: 0,
            winner: None,
            winning_bid: 0,
            winning_role: None,
        };
        env.storage().persistent().set(&DataKey::Auction(id), &auction);
        env.storage()
            .persistent()
            .set(&DataKey::Bidders(id), &Vec::<Address>::new(&env));
        bump(&env, id);

        AuctionCreated {
            auction_id: id,
            poster,
            token: auction.token,
            max_budget,
            commit_deadline,
            reveal_deadline,
        }
        .publish(&env);

        id
    }

    /// Verify a bid-validity Groth16 proof against the stored verifying key.
    /// Public inputs are `[commitment, auction_id, max_budget, bidder_hash]`.
    pub fn verify_bid_proof(
        env: Env,
        proof: Groth16Proof,
        commitment: BytesN<32>,
        auction_id: u64,
        max_budget: i128,
        bidder_hash: BytesN<32>,
    ) -> bool {
        match verify_sealed_proof(
            &env,
            &proof,
            &commitment,
            auction_id,
            max_budget,
            &bidder_hash,
        ) {
            Ok(()) => true,
            Err(_) => false,
        }
    }

    /// Store a sealed bid after verifying the Groth16 bid-validity proof.
    /// Compatible with custom ML-DSA-65 contract accounts because
    /// authorization is `bidder.require_auth()`.
    pub fn submit_sealed_bid(
        env: Env,
        auction_id: u64,
        bidder: Address,
        bid_commitment: BytesN<32>,
        encrypted_bid: Bytes,
        mldsa_pubkey_hash: BytesN<32>,
        mldsa_sig_hash: BytesN<32>,
        proof: Groth16Proof,
        role: Symbol,
    ) {
        bidder.require_auth();
        let mut auction = load_auction(&env, auction_id);
        require_open(&env, &auction);

        if env.ledger().timestamp() >= auction.commit_deadline {
            panic_with_error!(&env, Error::CommitPhaseClosed);
        }
        if is_zero_hash(&bid_commitment) {
            panic_with_error!(&env, Error::EmptyCommitment);
        }
        let bid_key = DataKey::Bid(auction_id, bidder.clone());
        if env.storage().persistent().has(&bid_key) {
            panic_with_error!(&env, Error::AlreadyBid);
        }

        let binding = bidder_hash(&env, &bidder, &role);
        if let Err(err) = verify_sealed_proof(
            &env,
            &proof,
            &bid_commitment,
            auction_id,
            auction.max_budget,
            &binding,
        ) {
            panic_with_error!(&env, err);
        }

        let bid = SealedBid {
            auction_id,
            bidder: bidder.clone(),
            bid_commitment: bid_commitment.clone(),
            encrypted_bid,
            mldsa_pubkey_hash: mldsa_pubkey_hash.clone(),
            mldsa_sig_hash: mldsa_sig_hash.clone(),
            revealed: false,
            bid_amount: 0,
            nonce: BytesN::from_array(&env, &[0u8; 32]),
            role: None,
        };
        env.storage().persistent().set(&bid_key, &bid);

        let mut bidders: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::Bidders(auction_id))
            .unwrap_or(Vec::new(&env));
        bidders.push_back(bidder.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Bidders(auction_id), &bidders);

        auction.bid_count += 1;
        env.storage()
            .persistent()
            .set(&DataKey::Auction(auction_id), &auction);
        bump(&env, auction_id);

        BidCommitted {
            auction_id,
            bidder,
            bid_commitment,
            mldsa_pubkey_hash,
            mldsa_sig_hash,
        }
        .publish(&env);
    }

    /// Reveal a previously committed bid. Allowed once the commit window has
    /// closed and before `reveal_deadline`. Recomputes the Poseidon commitment.
    pub fn reveal_bid(
        env: Env,
        auction_id: u64,
        bidder: Address,
        bid_amount: i128,
        nonce: BytesN<32>,
        role: Symbol,
    ) {
        bidder.require_auth();
        let mut auction = load_auction(&env, auction_id);
        require_open(&env, &auction);

        let now = env.ledger().timestamp();
        if now < auction.commit_deadline {
            panic_with_error!(&env, Error::RevealPhaseNotOpen);
        }
        if now >= auction.reveal_deadline {
            panic_with_error!(&env, Error::RevealPhaseClosed);
        }
        if bid_amount <= 0 || bid_amount > auction.max_budget {
            panic_with_error!(&env, Error::InvalidBidAmount);
        }

        let bid_key = DataKey::Bid(auction_id, bidder.clone());
        let mut bid: SealedBid = env
            .storage()
            .persistent()
            .get(&bid_key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::BidNotFound));
        if bid.revealed {
            panic_with_error!(&env, Error::AlreadyRevealed);
        }

        let expected = compute_commitment(&env, auction_id, &bidder, bid_amount, &nonce, &role);
        if expected != bid.bid_commitment {
            panic_with_error!(&env, Error::CommitmentMismatch);
        }

        bid.revealed = true;
        bid.bid_amount = bid_amount;
        bid.nonce = nonce;
        bid.role = Some(role.clone());
        env.storage().persistent().set(&bid_key, &bid);

        auction.reveal_count += 1;
        env.storage()
            .persistent()
            .set(&DataKey::Auction(auction_id), &auction);
        bump(&env, auction_id);

        BidRevealed {
            auction_id,
            bidder,
            bid_amount,
            role,
        }
        .publish(&env);
    }

    /// After `reveal_deadline`, pay the lowest revealed bid to the winner and
    /// refund the remainder to the poster. If nobody revealed, refund in full.
    pub fn clear_auction(env: Env, auction_id: u64) {
        let mut auction = load_auction(&env, auction_id);
        require_open(&env, &auction);
        if env.ledger().timestamp() < auction.reveal_deadline {
            panic_with_error!(&env, Error::ClearTooEarly);
        }

        let bidders: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::Bidders(auction_id))
            .unwrap_or(Vec::new(&env));

        let mut winner: Option<Address> = None;
        let mut winning_bid: i128 = 0;
        let mut winning_role: Option<Symbol> = None;

        for bidder in bidders.iter() {
            let bid: SealedBid = env
                .storage()
                .persistent()
                .get(&DataKey::Bid(auction_id, bidder.clone()))
                .unwrap();
            if !bid.revealed {
                continue;
            }
            let better = match &winner {
                None => true,
                Some(current) => {
                    bid.bid_amount < winning_bid
                        || (bid.bid_amount == winning_bid && bidder < *current)
                }
            };
            if better {
                winner = Some(bidder);
                winning_bid = bid.bid_amount;
                winning_role = bid.role.clone();
            }
        }

        let token = token::Client::new(&env, &auction.token);
        let vault = env.current_contract_address();

        match winner {
            Some(winner_addr) => {
                let refund = auction.max_budget - winning_bid;
                token.transfer(&vault, &winner_addr, &winning_bid);
                if refund > 0 {
                    token.transfer(&vault, &auction.poster, &refund);
                }
                auction.status = AuctionStatus::Cleared;
                auction.winner = Some(winner_addr.clone());
                auction.winning_bid = winning_bid;
                auction.winning_role = winning_role.clone();
                env.storage()
                    .persistent()
                    .set(&DataKey::Auction(auction_id), &auction);
                bump(&env, auction_id);

                AuctionCleared {
                    auction_id,
                    winner: winner_addr,
                    winning_bid,
                    refund,
                    role: winning_role.unwrap(),
                }
                .publish(&env);
            }
            None => {
                token.transfer(&vault, &auction.poster, &auction.max_budget);
                auction.status = AuctionStatus::Cancelled;
                env.storage()
                    .persistent()
                    .set(&DataKey::Auction(auction_id), &auction);
                bump(&env, auction_id);

                AuctionCancelled {
                    auction_id,
                    poster: auction.poster,
                    refund: auction.max_budget,
                }
                .publish(&env);
            }
        }
    }

    pub fn get_auction(env: Env, auction_id: u64) -> Auction {
        load_auction(&env, auction_id)
    }

    pub fn get_bid(env: Env, auction_id: u64, bidder: Address) -> SealedBid {
        env.storage()
            .persistent()
            .get(&DataKey::Bid(auction_id, bidder))
            .unwrap_or_else(|| panic_with_error!(&env, Error::BidNotFound))
    }

    pub fn get_bidders(env: Env, auction_id: u64) -> Vec<Address> {
        load_auction(&env, auction_id);
        env.storage()
            .persistent()
            .get(&DataKey::Bidders(auction_id))
            .unwrap_or(Vec::new(&env))
    }

    pub fn next_auction_id(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1)
    }

    /// Canonical commitment: Poseidon(auction_id, bidder_hash, bid_amount, salt).
    /// `nonce` is a 32-byte encoding of a 31-byte salt (leading zero byte).
    pub fn compute_commitment(
        env: Env,
        auction_id: u64,
        bidder: Address,
        bid_amount: i128,
        nonce: BytesN<32>,
        role: Symbol,
    ) -> BytesN<32> {
        compute_commitment(&env, auction_id, &bidder, bid_amount, &nonce, &role)
    }

    pub fn compute_bidder_hash(env: Env, bidder: Address, role: Symbol) -> BytesN<32> {
        bidder_hash(&env, &bidder, &role)
    }
}

fn load_auction(env: &Env, auction_id: u64) -> Auction {
    env.storage()
        .persistent()
        .get(&DataKey::Auction(auction_id))
        .unwrap_or_else(|| panic_with_error!(env, Error::AuctionNotFound))
}

fn load_vk(env: &Env) -> Groth16Vk {
    env.storage()
        .instance()
        .get(&DataKey::VerifyingKey)
        .unwrap_or_else(|| panic_with_error!(env, Error::VkNotInitialized))
}

fn require_open(env: &Env, auction: &Auction) {
    if auction.status != AuctionStatus::Open {
        panic_with_error!(env, Error::AlreadySettled);
    }
}

fn bump(env: &Env, auction_id: u64) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
    env.storage().persistent().extend_ttl(
        &DataKey::Auction(auction_id),
        PERSIST_THRESHOLD,
        PERSIST_BUMP,
    );
    env.storage().persistent().extend_ttl(
        &DataKey::Bidders(auction_id),
        PERSIST_THRESHOLD,
        PERSIST_BUMP,
    );
}

fn is_zero_hash(hash: &BytesN<32>) -> bool {
    hash.to_array() == [0u8; 32]
}

fn verify_sealed_proof(
    env: &Env,
    proof: &Groth16Proof,
    commitment: &BytesN<32>,
    auction_id: u64,
    max_budget: i128,
    binding: &BytesN<32>,
) -> Result<(), Error> {
    if max_budget <= 0 || max_budget > U64_MAX_I128 {
        return Err(Error::InvalidBudget);
    }
    let _ = canonical_fr(env, commitment)?;
    let _ = canonical_fr(env, binding)?;

    let mut public_inputs = Vec::new(env);
    public_inputs.push_back(commitment.clone());
    public_inputs.push_back(fr_from_u64(env, auction_id));
    public_inputs.push_back(fr_from_u64(env, max_budget as u64));
    public_inputs.push_back(binding.clone());

    verify_groth16(env, &load_vk(env), proof, &public_inputs)
}

/// First 31 bytes of SHA-256(xdr(bidder) || xdr(role)), as a 32-byte field element.
fn bidder_hash(env: &Env, bidder: &Address, role: &Symbol) -> BytesN<32> {
    let mut preimage = Bytes::new(env);
    preimage.append(&bidder.clone().to_xdr(env));
    preimage.append(&role.clone().to_xdr(env));
    let digest: BytesN<32> = env.crypto().sha256(&preimage).into();
    let mut out = [0u8; 32];
    out[1..].copy_from_slice(&digest.to_array()[..31]);
    BytesN::from_array(env, &out)
}

fn salt_field(env: &Env, nonce: &BytesN<32>) -> U256 {
    let bytes = nonce.to_array();
    if bytes[0] != 0 {
        panic_with_error!(env, Error::InvalidSalt);
    }
    U256::from_be_bytes(env, &Bytes::from(nonce.clone()))
}

fn u64_field(env: &Env, value: u64) -> U256 {
    U256::from_be_bytes(env, &Bytes::from(fr_from_u64(env, value)))
}

fn compute_commitment(
    env: &Env,
    auction_id: u64,
    bidder: &Address,
    bid_amount: i128,
    nonce: &BytesN<32>,
    role: &Symbol,
) -> BytesN<32> {
    if bid_amount <= 0 || bid_amount > U64_MAX_I128 {
        panic_with_error!(env, Error::InvalidBidAmount);
    }
    let binding = bidder_hash(env, bidder, role);
    let mut inputs = Vec::new(env);
    inputs.push_back(u64_field(env, auction_id));
    inputs.push_back(U256::from_be_bytes(env, &Bytes::from(binding)));
    inputs.push_back(u64_field(env, bid_amount as u64));
    inputs.push_back(salt_field(env, nonce));
    let hash = poseidon_hash::<5, Bn254Fr>(env, &inputs);
    hash.to_be_bytes()
        .try_into()
        .unwrap_or_else(|_| panic_with_error!(env, Error::InvalidPublicInput))
}

mod test;
