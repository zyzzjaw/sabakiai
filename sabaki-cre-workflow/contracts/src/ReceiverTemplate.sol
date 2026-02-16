// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ReceiverTemplate
 * @notice Base contract for receiving CRE workflow reports via KeystoneForwarder
 * @dev Implements the IReceiver interface expected by CRE's KeystoneForwarder.
 *      Subclasses implement _processReport() with their business logic.
 * 
 *      This is a minimal implementation for the hackathon.
 *      Production should use the official Chainlink contracts ReceiverTemplate.
 */
abstract contract ReceiverTemplate {
    
    address public forwarder;
    address public owner;
    
    // Workflow metadata decoded from CRE reports
    struct WorkflowMetadata {
        bytes32 workflowId;
        bytes32 workflowName;
        address workflowOwner;
        bytes32 reportId;
    }
    
    event ReportReceived(
        bytes32 indexed workflowId,
        bytes32 indexed reportId,
        address sender
    );
    
    error UnauthorizedForwarder(address sender);
    error UnauthorizedCaller(address sender);
    
    modifier onlyOwner() {
        if (msg.sender != owner) revert UnauthorizedCaller(msg.sender);
        _;
    }
    
    modifier onlyForwarder() {
        if (msg.sender != forwarder) revert UnauthorizedForwarder(msg.sender);
        _;
    }
    
    constructor(address _forwarderAddress) {
        forwarder = _forwarderAddress;
        owner = msg.sender;
    }
    
    /**
     * @notice Called by KeystoneForwarder to deliver a workflow report
     * @param metadata ABI-encoded workflow metadata (id, name, owner, reportId)
     * @param report ABI-encoded report payload (your custom data)
     */
    function onReport(
        bytes calldata metadata,
        bytes calldata report
    ) external onlyForwarder {
        WorkflowMetadata memory meta = _decodeMetadata(metadata);
        
        emit ReportReceived(meta.workflowId, meta.reportId, msg.sender);
        
        // Delegate to subclass implementation
        _processReport(report);
    }
    
    /**
     * @notice Process the report payload - implement in subclass
     * @param report ABI-encoded report data
     */
    function _processReport(bytes calldata report) internal virtual;
    
    /**
     * @notice Decode workflow metadata from CRE
     */
    function _decodeMetadata(bytes calldata metadata) 
        internal pure returns (WorkflowMetadata memory) 
    {
        (bytes32 workflowId, bytes32 workflowName, address workflowOwner, bytes32 reportId) = 
            abi.decode(metadata, (bytes32, bytes32, address, bytes32));
        return WorkflowMetadata(workflowId, workflowName, workflowOwner, reportId);
    }
    
    /**
     * @notice Update forwarder address (owner only)
     */
    function setForwarder(address _forwarder) external onlyOwner {
        forwarder = _forwarder;
    }
    
    /**
     * @notice Transfer ownership
     */
    function transferOwnership(address newOwner) external onlyOwner {
        owner = newOwner;
    }
    
    /**
     * @notice ERC165 interface detection
     */
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        // IReceiver interface ID
        return interfaceId == 0x01ffc9a7 || // ERC165
               interfaceId == 0x805f2132;   // IReceiver (onReport selector)
    }
}
