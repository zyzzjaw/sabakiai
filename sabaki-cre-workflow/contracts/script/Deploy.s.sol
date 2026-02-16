// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console} from "forge-std/Script.sol";
import {AttestationRegistry} from "../src/AttestationRegistry.sol";

/**
 * @title Deploy
 * @notice Deploys AttestationRegistry to Avalanche Fuji
 * 
 * Usage:
 *   export PRIVATE_KEY=0x...
 *   export FUJI_RPC_URL=https://api.avax-test.network/ext/bc/C/rpc
 *   forge script script/Deploy.s.sol --rpc-url $FUJI_RPC_URL --broadcast
 */
contract Deploy is Script {
    
    // Chainlink KeystoneForwarder on Avalanche Fuji
    // This is a placeholder - update with actual CRE forwarder address
    // For hackathon demo, we use the deployer as forwarder (allows direct writes)
    address constant KEYSTONE_FORWARDER = address(0);
    
    // ERC-8004 Agent Identity Registry on Avalanche Fuji
    address constant AGENT_REGISTRY = 0x947B58885eee5f47C12a1B4320fFc7DC34aC6652;
    
    function run() external {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);
        
        console.log("Deployer:", deployer);
        console.log("Chain ID:", block.chainid);
        console.log("Agent Registry:", AGENT_REGISTRY);
        
        vm.startBroadcast(deployerPrivateKey);
        
        // For hackathon demo: use deployer as forwarder
        // This allows direct writeAttestation() calls
        // In production, use actual KeystoneForwarder address
        address forwarder = deployer;
        
        AttestationRegistry registry = new AttestationRegistry(forwarder, AGENT_REGISTRY);
        
        console.log("AttestationRegistry deployed at:", address(registry));
        console.log("Forwarder (owner):", forwarder);
        console.log("Agent Registry:", AGENT_REGISTRY);
        
        vm.stopBroadcast();
        
        // Output for easy copy-paste
        console.log("");
        console.log("=== Add to .env ===");
        console.log("ATTESTATION_REGISTRY_ADDRESS=%s", address(registry));
    }
}
