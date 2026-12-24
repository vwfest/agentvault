//! AgentVault sealed-bid auction.
//!
//! A poster escrows `max_budget` of a SEP-41 token (USDC SAC or the demo
//! mintable test USDC). Agents submit hash commitments plus an encrypted
//! payload, then reveal `(bid_amount, nonce, role)`. After the reveal window
//! the lowest valid bid wins: the winner is paid `winning_bid` and the poster
//! is refunded `max_budget - winning_bid`. If nobody reveals, the poster is
//! refunded in full.
//!
//! `submit_sealed_bid` and `reveal_bid` call `bidder.require_auth()`, so a
//! bidder may be a classic `G...` account or a custom contract account such as
//! the ML-DSA-65 account in `contracts/mldsa-account`.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    xdr::ToXdr, Address, Bytes, BytesN, Env, Symbol, Vec,
};

const DAY_IN_LEDGERS: u32 = 17280;
const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;
const PERSIST_BUMP: u32 = 60 * DAY_IN_LEDGERS;
const PERSIST_THRESHOLD: u32 = PERSIST_BUMP - DAY_IN_LEDGERS;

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
        if max_budget <= 0 {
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

    /// Store a sealed bid. Compatible with custom ML-DSA-65 contract accounts
    /// because authorization is `bidder.require_auth()`.
    pub fn submit_sealed_bid(
        env: Env,
        auction_id: u64,
        bidder: Address,
        bid_commitment: BytesN<32>,
        encrypted_bid: Bytes,
        mldsa_pubkey_hash: BytesN<32>,
        mldsa_sig_hash: BytesN<32>,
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
    /// closed and before `reveal_deadline`.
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

    /// Canonical commitment: sha256(auction_id || bidder || bid_amount || nonce || role).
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
}

fn load_auction(env: &Env, auction_id: u64) -> Auction {
    env.storage()
        .persistent()
        .get(&DataKey::Auction(auction_id))
        .unwrap_or_else(|| panic_with_error!(env, Error::AuctionNotFound))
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

fn compute_commitment(
    env: &Env,
    auction_id: u64,
    bidder: &Address,
    bid_amount: i128,
    nonce: &BytesN<32>,
    role: &Symbol,
) -> BytesN<32> {
    let mut preimage = Bytes::new(env);
    preimage.extend_from_array(&auction_id.to_be_bytes());
    preimage.append(&bidder.clone().to_xdr(env));
    preimage.extend_from_array(&bid_amount.to_be_bytes());
    preimage.append(&Bytes::from(nonce.clone()));
    preimage.append(&role.clone().to_xdr(env));
    env.crypto().sha256(&preimage).into()
}

mod test;
