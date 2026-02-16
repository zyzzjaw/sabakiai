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
    
    function run() external {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);
        
        console.log("Deployer:", deployer);
        console.log("Chain ID:", block.chainid);
        
        vm.startBroadcast(deployerPrivateKey);
        
        // For hackathon demo: use deployer as forwarder
        // This allows direct writeAttestation() calls
        // In production, use actual KeystoneForwarder address
        address forwarder = deployer;
        
        AttestationRegistry registry = new AttestationRegistry(forwarder);
        
        console.log("AttestationRegistry deployed at:", address(registry));
        console.log("Forwarder (owner):", forwarder);
        
        vm.stopBroadcast();
        
        // Output for easy copy-paste
        console.log("");
        console.log("=== Add to .env ===");
        console.log("ATTESTATION_REGISTRY_ADDRESS=%s", address(registry));
    }
}
