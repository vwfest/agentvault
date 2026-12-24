pragma circom 2.1.6;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/comparators.circom";
include "circomlib/circuits/bitify.circom";

/// Bid-validity circuit for AgentVault sealed bids.
///
/// Private: bid_amount (u64 base units), salt (field element from a 31-byte nonce).
/// Public:  auction_id, max_budget, bidder_hash.
/// Output:  commitment = Poseidon(auction_id, bidder_hash, bid_amount, salt).
///
/// Range checks use 64-bit decomposition so comparisons cannot wrap in the
/// BN254 scalar field. `reveal_bid` recomputes the same Poseidon commitment.
template BidValidity() {
    signal input bid_amount;
    signal input salt;
    signal input auction_id;
    signal input max_budget;
    signal input bidder_hash;
    signal output commitment;

    component bidBits = Num2Bits(64);
    bidBits.in <== bid_amount;

    component budgetBits = Num2Bits(64);
    budgetBits.in <== max_budget;

    component auctionBits = Num2Bits(64);
    auctionBits.in <== auction_id;

    // salt is a 248-bit value (31-byte nonce), strictly inside BN254 Fr.
    component saltBits = Num2Bits(248);
    saltBits.in <== salt;

    component bidderBits = Num2Bits(248);
    bidderBits.in <== bidder_hash;

    // bid_amount > 0
    component gtZero = GreaterThan(64);
    gtZero.in[0] <== bid_amount;
    gtZero.in[1] <== 0;
    gtZero.out === 1;

    // bid_amount <= max_budget
    component leBudget = LessEqThan(64);
    leBudget.in[0] <== bid_amount;
    leBudget.in[1] <== max_budget;
    leBudget.out === 1;

    component hasher = Poseidon(4);
    hasher.inputs[0] <== auction_id;
    hasher.inputs[1] <== bidder_hash;
    hasher.inputs[2] <== bid_amount;
    hasher.inputs[3] <== salt;
    commitment <== hasher.out;
}

component main {public [auction_id, max_budget, bidder_hash]} = BidValidity();
