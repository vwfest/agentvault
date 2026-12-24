import { proveBid, bytesToHex, randomSalt, terminateProver } from "./index.ts";

type CliArgs = {
  auctionId: bigint;
  maxBudget: bigint;
  bidder: string;
  role: string;
  bidAmount: bigint;
  saltHex?: string;
};

function parseArgs(argv: string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  const auctionId = get("--auction-id");
  const maxBudget = get("--max-budget");
  const bidder = get("--bidder");
  const role = get("--role");
  const bidAmount = get("--bid-amount");
  if (!auctionId || !maxBudget || !bidder || !role || !bidAmount) {
    throw new Error(
      "usage: cli.ts --auction-id N --max-budget N --bidder C... --role name --bid-amount N [--salt hex]",
    );
  }
  return {
    auctionId: BigInt(auctionId),
    maxBudget: BigInt(maxBudget),
    bidder,
    role,
    bidAmount: BigInt(bidAmount),
    saltHex: get("--salt"),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const salt = args.saltHex
    ? Uint8Array.from(Buffer.from(args.saltHex, "hex"))
    : randomSalt();
  const proof = await proveBid({
    auctionId: args.auctionId,
    maxBudget: args.maxBudget,
    bidder: args.bidder,
    role: args.role,
    bidAmount: args.bidAmount,
    salt,
  });
  process.stdout.write(
    JSON.stringify({
      commitment: bytesToHex(proof.commitment),
      salt: bytesToHex(salt),
      bidderHash: proof.bidderHash.toString(),
      publicSignals: proof.publicSignals,
      proof: {
        a: bytesToHex(proof.encoded.a),
        b: bytesToHex(proof.encoded.b),
        c: bytesToHex(proof.encoded.c),
        bytes: bytesToHex(proof.encoded.bytes),
      },
    }),
  );
  await terminateProver();
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  try {
    await terminateProver();
  } catch {
    // Worker shutdown is best-effort after a proving error.
  }
  process.exit(1);
});
