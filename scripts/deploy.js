/**
 * ProofLens — Deployment Script
 *
 * Deploys ProofRegistry v2 then ProofNFT (linked to registry).
 *
 * Usage:
 *   npm run deploy                   → Base Sepolia testnet
 *   npm run deploy:mainnet           → Base mainnet
 *
 * After deployment, copy the addresses into:
 *   backend/blockchain.js   → CONTRACT_ADDRESS, PROOF_NFT_ADDRESS
 *   backend/api-server.js   → CONTRACT_ADDRESS env var
 */

const hre = require("hardhat");
const { ethers } = hre;

async function main() {
  const [deployer] = await ethers.getSigners();
  const network    = hre.network.name;
  const balance    = await ethers.provider.getBalance(deployer.address);

  console.log('\n  ProofLens Deployment');
  console.log('  ─────────────────────────────────────────');
  console.log(`  Network:  ${network}`);
  console.log(`  Deployer: ${deployer.address}`);
  console.log(`  Balance:  ${ethers.formatEther(balance)} ETH`);
  console.log();

  if (balance < ethers.parseEther('0.01')) {
    console.warn('  ⚠ Low balance. May not have enough for gas. Continue anyway.\n');
  }

  // ── Deploy ProofRegistry ────────────────────────────────────────────────

  console.log('  [1/2] Deploying ProofRegistry...');
  const ProofRegistry = await ethers.getContractFactory("ProofRegistry");
  const registry      = await ProofRegistry.deploy();
  await registry.waitForDeployment();
  const registryAddr  = await registry.getAddress();
  console.log(`  ✓ ProofRegistry: ${registryAddr}`);

  // ── Deploy ProofNFT ─────────────────────────────────────────────────────

  console.log('  [2/2] Deploying ProofNFT...');
  const ProofNFT = await ethers.getContractFactory("ProofNFT");
  const nft      = await ProofNFT.deploy(registryAddr);
  await nft.waitForDeployment();
  const nftAddr  = await nft.getAddress();
  console.log(`  ✓ ProofNFT:      ${nftAddr}`);

  // ── Wire them together ──────────────────────────────────────────────────

  console.log('\n  Wiring NFT contract into registry...');
  const setNftTx = await registry.setNFTContract(nftAddr);
  await setNftTx.wait();
  console.log('  ✓ Registry now points to NFT contract');

  // ── Summary ─────────────────────────────────────────────────────────────

  const blockNumber = await ethers.provider.getBlockNumber();
  const explorer    = network.includes('testnet')
    ? 'https://sepolia.basescan.org'
    : 'https://basescan.org';

  console.log('\n  ─────────────────────────────────────────');
  console.log('  Deployment Complete');
  console.log('  ─────────────────────────────────────────');
  console.log(`  Block:          ${blockNumber}`);
  console.log(`  ProofRegistry:  ${registryAddr}`);
  console.log(`    ${explorer}/address/${registryAddr}`);
  console.log(`  ProofNFT:       ${nftAddr}`);
  console.log(`    ${explorer}/address/${nftAddr}`);

  console.log('\n  ─────────────────────────────────────────');
  console.log('  Next: update these constants');
  console.log('  ─────────────────────────────────────────');
  console.log(`  backend/blockchain.js:`);
  console.log(`    CONTRACT_ADDRESS  = '${registryAddr}'`);
  console.log(`    PROOF_NFT_ADDRESS = '${nftAddr}'`);
  console.log(`\n  backend/api-server.js:`);
  console.log(`    CONTRACT_ADDRESS=${registryAddr} node backend/api-server.js`);
  console.log();

  // Write addresses to a local file for reference
  const fs = require('fs');
  const deployRecord = {
    network,
    deployedAt:      new Date().toISOString(),
    blockNumber,
    deployer:        deployer.address,
    proofRegistry:   registryAddr,
    proofNFT:        nftAddr,
  };

  fs.writeFileSync(
    'deployments.json',
    JSON.stringify(deployRecord, null, 2),
    'utf8'
  );
  console.log('  Saved deployment record to deployments.json\n');
}

main().catch(e => {
  console.error('\n  ✗ Deployment failed:', e.message);
  process.exit(1);
});
