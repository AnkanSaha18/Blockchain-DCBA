import "@nomicfoundation/hardhat-toolbox";
import "hardhat-gas-reporter";

export default {
  solidity: {
    version: "0.8.20",
    settings: { optimizer: { enabled: true, runs: 200 } }
  },
  gasReporter: {
    enabled: true,
    outputFile: "gas-report.txt",
    noColors: true,
  },
  networks: {
    // Default (automine) is what `npx hardhat test` needs — every tx mines
    // instantly and the 112-case suite runs in seconds.
    //
    // `oracle/bench-oracle.js` however submits K prescriptions concurrently
    // with explicit nonces, to measure the PDC's acceptance rate rather than
    // its round-trip latency. Automining rejects that outright:
    //   "Nonce too high. Expected nonce to be 0 but got 199.
    //    Note that transactions can't be queued when automining."
    // Interval mining accepts the queue AND gives a realistic ~1 s block
    // period, so the quorum-latency figures mean something.
    //
    // Enable for the node only:  DCBA_INTERVAL_MINING=1 npx hardhat node
    hardhat: process.env.DCBA_INTERVAL_MINING === "1"
      ? { mining: { auto: false, interval: 1000 } }
      : {},
    localhost: { url: "http://127.0.0.1:8545" }
  }
};