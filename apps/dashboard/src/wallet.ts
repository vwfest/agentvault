export type WalletKind = "varial" | "freighter";

export type WalletSession = {
  kind: WalletKind;
  address: string;
  network?: string;
};

type WalletApi = {
  isConnected: () => Promise<{ isConnected: boolean; error?: { message: string } }>;
  requestAccess: () => Promise<{ address: string; error?: { message: string } }>;
  getNetwork?: () => Promise<{ network: string; error?: { message: string } }>;
  signTransaction: (
    xdr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ) => Promise<{ signedTxXdr: string; error?: { message: string } }>;
};

async function loadApi(kind: WalletKind): Promise<WalletApi> {
  if (kind === "varial") {
    return (await import("@stellar/varial-sdk")) as unknown as WalletApi;
  }
  return (await import("@stellar/freighter-api")) as unknown as WalletApi;
}

export async function detectWallets(): Promise<WalletKind[]> {
  const found: WalletKind[] = [];
  for (const kind of ["varial", "freighter"] as WalletKind[]) {
    try {
      const api = await loadApi(kind);
      const result = await api.isConnected();
      if (result.isConnected) found.push(kind);
    } catch {
      // Extension not present in this browser.
    }
  }
  return found;
}

export async function connectWallet(kind: WalletKind): Promise<WalletSession> {
  const api = await loadApi(kind);
  const connected = await api.isConnected();
  if (!connected.isConnected) {
    throw new Error(
      kind === "varial"
        ? "Varial is not installed in this browser."
        : "Freighter is not installed in this browser.",
    );
  }
  const access = await api.requestAccess();
  if (access.error || !access.address) {
    throw new Error(access.error?.message ?? "Wallet access was denied.");
  }
  let network: string | undefined;
  if (api.getNetwork) {
    const net = await api.getNetwork();
    network = net.network;
  }
  return { kind, address: access.address, network };
}

export async function signWithWallet(
  kind: WalletKind,
  xdr: string,
  address: string,
): Promise<string> {
  const api = await loadApi(kind);
  const signed = await api.signTransaction(xdr, {
    networkPassphrase: "Test SDF Network ; September 2015",
    address,
  });
  if (signed.error || !signed.signedTxXdr) {
    throw new Error(signed.error?.message ?? "Wallet did not return a signed transaction.");
  }
  return signed.signedTxXdr;
}
